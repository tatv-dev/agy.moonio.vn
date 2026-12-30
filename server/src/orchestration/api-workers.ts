import fs from 'node:fs';
import { CODING_TOOLS, executeWorkspaceTool } from '../external/runtime.js';
import { listExternalCatalogModels, normalizeBaseUrl, resolveExternalModelSelection } from '../external/store.js';
import { generateLocalText, listLocalModels } from '../local/inference.js';
import { assertPathInAllowedRoots } from '../projects/fs-safe.js';
import { isRestScriptsWorkspace } from '../rest-client/ai-policy.js';
import { redactToolOutput } from '../security/toolcall-redaction.js';
import type { WorkerContext, WorkerModel } from './types.js';

const MAX_RESPONSE_BYTES = 128 * 1024;
const MAX_OUTPUT_CHARS = 8192;
const MAX_WORKER_TOOL_STEPS = 25;

export async function listApiWorkers(): Promise<WorkerModel[]> {
  // An unavailable optional inference socket should not hide external models.
  const local = await listLocalModels().catch(() => []);
  return [
    ...local.map(({ id, name }): WorkerModel => ({ id: `local:${id}`, name, provider: 'local', modelId: id })),
    ...listExternalCatalogModels().map(({ id, name }): WorkerModel => ({
      id: `external:${id}`, name, provider: 'external', modelId: id,
    })),
  ];
}

function boundedText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('Worker returned no text.');
  return trimmed.slice(0, MAX_OUTPUT_CHARS).replace(/[\uD800-\uDBFF]$/, '');
}

function isAllowedWorkspaceDir(root: string): boolean {
  if (!root || isRestScriptsWorkspace(root)) return false;
  try {
    const safeRoot = assertPathInAllowedRoots(root);
    return fs.existsSync(safeRoot) && fs.statSync(safeRoot).isDirectory();
  } catch {
    return false;
  }
}

async function readBoundedJson(response: Response, signal: AbortSignal): Promise<Record<string, unknown>> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing response body.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error('Response too large.');
    }
    chunks.push(value);
  }
  signal.throwIfAborted();
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

function extractTextFromJson(data: Record<string, unknown>, anthropic: boolean): string {
  const choices = Array.isArray(data?.choices) ? data.choices : [];
  const firstMsg = (choices[0] as Record<string, unknown> | undefined)?.message as Record<string, unknown> | undefined;
  const content = anthropic ? data?.content : firstMsg?.content;
  if (!anthropic && typeof content === 'string') {
    if (content.trim()) return content;
    if (typeof firstMsg?.reasoning_content === 'string' && firstMsg.reasoning_content.trim()) {
      return firstMsg.reasoning_content;
    }
    return '';
  }
  if (!Array.isArray(content)) {
    if (!anthropic && typeof firstMsg?.reasoning_content === 'string') return firstMsg.reasoning_content;
    return '';
  }
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('\n');
}

async function postWorkerJson(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  signal: AbortSignal,
  apiKey: string,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      signal,
      redirect: 'error',
      body: JSON.stringify(body),
    });
  } catch {
    signal.throwIfAborted();
    throw new Error('External worker request failed.');
  }
  // Retry once without max_tokens when custom OpenAI-compatible proxies/models reject max_tokens with HTTP 400.
  if (response.status === 400 && 'max_tokens' in body && !url.endsWith('/messages')) {
    await response.body?.cancel().catch(() => {});
    const retryBody = { ...body };
    delete retryBody.max_tokens;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        signal,
        redirect: 'error',
        body: JSON.stringify(retryBody),
      });
    } catch {
      signal.throwIfAborted();
      throw new Error('External worker request failed.');
    }
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`External worker returned HTTP ${response.status}.`);
  }
  const data = await readBoundedJson(response, signal).catch(() => {
    signal.throwIfAborted();
    throw new Error('Invalid or oversized external worker response.');
  });
  signal.throwIfAborted();
  const serialized = JSON.stringify(data);
  if (apiKey && serialized.includes(apiKey)) throw new Error('Unsafe external worker response.');
  return data;
}

function formatWorkerToolStep(name: string, args: Record<string, unknown>): string {
  const target =
    (typeof args.path === 'string' && args.path) ||
    (typeof args.command === 'string' && args.command) ||
    (typeof args.query === 'string' && args.query) ||
    '';
  const raw = target ? `${name}(${target})` : name;
  return redactToolOutput(raw).replace(/\s+/g, ' ').trim().slice(0, 120);
}

export async function runApiWorker({ model, root, task, signal, onProgress }: WorkerContext): Promise<string> {
  signal.throwIfAborted();
  if (model.provider === 'local') {
    const text = await generateLocalText(model.modelId, task, { maxTokens: 512, signal });
    signal.throwIfAborted();
    return boundedText(text);
  }
  if (model.provider !== 'external') throw new Error('Unsupported API worker.');
  const selection = resolveExternalModelSelection(model.modelId);
  if (!selection) throw new Error('External model is no longer available.');
  const { provider, modelId } = selection;
  const anthropic = provider.apiFormat === 'anthropic-messages';
  const endpoint = anthropic ? '/messages' : '/chat/completions';
  const url = normalizeBaseUrl(provider.baseUrl) + endpoint;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (anthropic) {
    headers['anthropic-version'] = '2023-06-01';
    if (provider.apiKey) headers['x-api-key'] = provider.apiKey;
  } else if (provider.apiKey) {
    headers.authorization = `Bearer ${provider.apiKey}`;
  }

  const canUseTools = isAllowedWorkspaceDir(root);
  if (!canUseTools) {
    const data = await postWorkerJson(
      url,
      headers,
      { model: modelId, max_tokens: 2048, stream: false, messages: [{ role: 'user', content: task }] },
      signal,
      provider.apiKey,
    );
    const text = extractTextFromJson(data, anthropic);
    if (provider.apiKey && text.includes(provider.apiKey)) throw new Error('Unsafe external worker response.');
    return boundedText(text);
  }

  const messages: Array<Record<string, unknown>> = [{ role: 'user', content: task }];
  const openAiTools = CODING_TOOLS.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
  const anthropicTools = CODING_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));

  let finalText = '';
  const toolSummaries: string[] = [];

  for (let step = 0; step < MAX_WORKER_TOOL_STEPS; step++) {
    signal.throwIfAborted();
    const body = anthropic
      ? { model: modelId, max_tokens: 4096, stream: false, messages, tools: anthropicTools }
      : { model: modelId, stream: false, messages, tools: openAiTools };

    const data = await postWorkerJson(url, headers, body, signal, provider.apiKey);

    if (anthropic) {
      const blocks = Array.isArray(data.content) ? (data.content as Array<Record<string, unknown>>) : [];
      const textPart = blocks
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text as string)
        .join('\n');
      if (textPart.trim()) finalText = textPart;
      const toolUses = blocks.filter((b) => b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string');
      if (toolUses.length === 0) break;

      messages.push({ role: 'assistant', content: blocks });
      const toolResults: Array<Record<string, unknown>> = [];
      for (const tu of toolUses) {
        signal.throwIfAborted();
        const name = tu.name as string;
        const args = (tu.input && typeof tu.input === 'object' ? tu.input : {}) as Record<string, unknown>;
        onProgress?.(formatWorkerToolStep(name, args));
        const out = await executeWorkspaceTool(root, name, args, signal, provider.id, provider.name);
        toolSummaries.push(`${name}: ${out.slice(0, 120)}`);
        toolResults.push({ type: 'tool_result', tool_use_id: tu.id, content: out });
      }
      messages.push({ role: 'user', content: toolResults });
    } else {
      const choices = Array.isArray(data.choices) ? (data.choices as Array<Record<string, unknown>>) : [];
      const msg = (choices[0]?.message ?? {}) as Record<string, unknown>;
      const textPart = extractTextFromJson(data, false);
      const toolCalls = Array.isArray(msg.tool_calls) ? (msg.tool_calls as Array<Record<string, unknown>>) : [];
      if (textPart.trim() && (toolCalls.length === 0 || typeof msg.content === 'string')) {
        finalText = textPart;
      }
      if (toolCalls.length === 0) break;

      messages.push({
        role: 'assistant',
        content: typeof msg.content === 'string' ? msg.content : '',
        tool_calls: toolCalls,
      });
      for (const tc of toolCalls) {
        signal.throwIfAborted();
        const fn = (tc.function ?? {}) as Record<string, unknown>;
        const name = typeof fn.name === 'string' ? fn.name : '';
        let args: Record<string, unknown> = {};
        if (typeof fn.arguments === 'string' && fn.arguments.trim()) {
          try {
            args = JSON.parse(fn.arguments) as Record<string, unknown>;
          } catch {
            args = {};
          }
        }
        onProgress?.(formatWorkerToolStep(name, args));
        const out = await executeWorkspaceTool(root, name, args, signal, provider.id, provider.name);
        toolSummaries.push(`${name}: ${out.slice(0, 120)}`);
        messages.push({ role: 'tool', tool_call_id: tc.id, content: out });
      }
    }
  }

  const output = finalText.trim() || toolSummaries.join('\n');
  if (provider.apiKey && output.includes(provider.apiKey)) throw new Error('Unsafe external worker response.');
  return boundedText(output);
}
