import { listExternalCatalogModels, normalizeBaseUrl, resolveExternalModelSelection } from '../external/store.js';
import { generateLocalText, listLocalModels } from '../local/inference.js';
import type { WorkerContext, WorkerModel } from './types.js';

const MAX_RESPONSE_BYTES = 128 * 1024;
const MAX_OUTPUT_CHARS = 8192;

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

// Bound the decoded body even if the provider ignores max_tokens or omits Content-Length.
async function readText(response: Response, anthropic: boolean): Promise<string> {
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
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const content = anthropic ? data?.content : data?.choices?.[0]?.message?.content;
  if (!anthropic && typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text).join('\n');
}

export async function runApiWorker({ model, task, signal }: WorkerContext): Promise<string> {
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
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (anthropic) {
    headers['anthropic-version'] = '2023-06-01';
    if (provider.apiKey) headers['x-api-key'] = provider.apiKey;
  } else if (provider.apiKey) {
    headers.authorization = `Bearer ${provider.apiKey}`;
  }

  // Never surface provider error bodies, fetch errors, or JSON parser excerpts.
  let response: Response;
  try {
    response = await fetch(normalizeBaseUrl(provider.baseUrl) + endpoint, {
      method: 'POST', headers, signal, redirect: 'error',
      body: JSON.stringify({ model: modelId, max_tokens: 2048, stream: false, messages: [{ role: 'user', content: task }] }),
    });
  } catch {
    signal.throwIfAborted();
    throw new Error('External worker request failed.');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`External worker returned HTTP ${response.status}.`);
  }
  const text = await readText(response, anthropic).catch(() => {
    signal.throwIfAborted();
    throw new Error('Invalid or oversized external worker response.');
  });
  signal.throwIfAborted();
  if (provider.apiKey && text.includes(provider.apiKey)) throw new Error('Unsafe external worker response.');
  return boundedText(text);
}
