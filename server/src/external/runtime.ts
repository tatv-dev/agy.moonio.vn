import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { AcpEvent, ExecutionMode, PromptAttachment, QueueItemView, QueuedPrompt } from '../antigravity/acp-bridge.js';
import { consumeSessionHandoff } from '../antigravity/session-handoff.js';
import { captureTurnCheckpoint } from '../antigravity/session-checkpoints.js';
import { maybeAutoTitleSession } from '../antigravity/session-title.js';
import { getDb, recordSessionUsage } from '../db/index.js';
import { assertPathInAllowedRoots } from '../projects/fs-safe.js';
import { runProjectVerification } from '../projects/verify-hook.js';
import { redactToolOutput } from '../security/toolcall-redaction.js';
import { assertProviderCommandAllowed, assertProviderPathAllowed, findBlockedPathMatch } from '../security/provider-path-policy.js';
import { listExternalCatalogModels, resolveExternalModelSelection } from './store.js';
import { buildRestAiPolicyPrompt, isRestScriptsWorkspace, wrapRestAiPrompt } from '../rest-client/ai-policy.js';

type ToolDef = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};

export const CODING_TOOLS: ToolDef[] = [
  {
    name: 'list_dir',
    description: 'List files and directories inside the project workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Project-relative directory path (default ".").' },
        maxDepth: { type: 'number', description: 'Maximum traversal depth (1-3, default 2).' },
      },
    },
  },
  {
    name: 'read_file',
    description: 'Read a UTF-8 text file inside the project workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Project-relative file path.' },
        startLine: { type: 'number', description: '1-based start line.' },
        endLine: { type: 'number', description: '1-based end line.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a file in the project workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Project-relative file path.' },
        content: { type: 'string', description: 'Full file contents.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Replace an exact text snippet inside an existing project file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Project-relative file path.' },
        oldText: { type: 'string', description: 'Exact existing text to replace.' },
        newText: { type: 'string', description: 'Replacement text.' },
      },
      required: ['path', 'oldText', 'newText'],
    },
  },
  {
    name: 'search_files',
    description: 'Search for a literal text query across UTF-8 project files.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Case-insensitive literal substring to search.' },
        path: { type: 'string', description: 'Optional project-relative subdirectory.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'run_command',
    description: 'Run a shell command inside the project workspace.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to execute.' },
        cwd: { type: 'string', description: 'Optional project-relative working directory.' },
      },
      required: ['command'],
    },
  },
];

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', '.next', '.turbo', 'build', 'coverage']);

function resolveWorkspacePath(projectRoot: string, rawPath = '.'): { fullPath: string; relPath: string } {
  const validRoot = assertPathInAllowedRoots(projectRoot);
  const candidate = path.resolve(validRoot, rawPath || '.');
  const rel = path.relative(validRoot, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Path must stay inside the project workspace.');
  }
  return { fullPath: candidate, relPath: rel.replace(/\\/g, '/') || '.' };
}

function toolKindForName(name: string): string {
  switch (name) {
    case 'read_file': return 'read';
    case 'write_file':
    case 'edit_file': return 'edit';
    case 'list_dir':
    case 'search_files': return 'search';
    case 'run_command': return 'execute';
    default: return 'other';
  }
}

function toolTitleForCall(name: string, args: Record<string, unknown>): string {
  if (name === 'run_command' && typeof args.command === 'string') return `Run: ${args.command}`;
  if (typeof args.path === 'string' && args.path) return `${name}: ${args.path}`;
  if (name === 'search_files' && typeof args.query === 'string') return `Search: ${args.query}`;
  return name;
}

function runShellCommand(command: string, cwd: string, signal: AbortSignal): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const cap = 48_000;
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < cap) stdout += chunk.toString('utf8').slice(0, cap - stdout.length);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < cap) stderr += chunk.toString('utf8').slice(0, cap - stderr.length);
    });
    const onAbort = () => {
      child.kill('SIGTERM');
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      stderr += '\n[Command timed out after 120s]';
    }, 120_000);
    child.on('error', (err) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve({ exitCode, stdout, stderr });
    });
  });
}

/** Executes a workspace coding tool inside `projectRoot` with `ALLOWED_ROOTS` and toolcall redaction enforced. */
export async function executeWorkspaceTool(
  projectRoot: string,
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  providerId?: string,
  providerLabel?: string,
): Promise<string> {
  try {
    if (name === 'list_dir') {
      const { fullPath, relPath } = resolveWorkspacePath(projectRoot, typeof args.path === 'string' ? args.path : '.');
      assertProviderPathAllowed(providerId, fullPath, relPath, providerLabel);
      const maxDepth = Math.min(3, Math.max(1, Number(args.maxDepth) || 2));
      const lines: string[] = [];
      const walk = (dir: string, depth: number, prefix: string) => {
        if (lines.length >= 250) return;
        const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          if (IGNORED_DIRS.has(entry.name)) continue;
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (findBlockedPathMatch(providerId, path.join(dir, entry.name), rel)) continue;
          lines.push(entry.isDirectory() ? `${rel}/` : rel);
          if (lines.length >= 250) return;
          if (entry.isDirectory() && depth < maxDepth) {
            walk(path.join(dir, entry.name), depth + 1, rel);
          }
        }
      };
      walk(fullPath, 1, relPath === '.' ? '' : relPath);
      return lines.join('\n') || '(empty directory)';
    }
    if (name === 'read_file') {
      const { fullPath, relPath } = resolveWorkspacePath(projectRoot, String(args.path ?? ''));
      assertProviderPathAllowed(providerId, fullPath, relPath, providerLabel);
      const stat = fs.statSync(fullPath);
      if (!stat.isFile() || stat.size > 512_000) throw new Error('File is missing or larger than 500 KB.');
      const allLines = fs.readFileSync(fullPath, 'utf8').split(/\r?\n/);
      const start = Math.max(1, Number(args.startLine) || 1);
      const end = Math.min(allLines.length, Number(args.endLine) || Math.min(allLines.length, start + 299));
      return redactToolOutput(
        allLines.slice(start - 1, end).map((l, idx) => `${start + idx}: ${l}`).join('\n'),
        { filePath: relPath, toolName: 'read_file', provider: providerLabel },
      );
    }
    if (name === 'write_file') {
      const { fullPath, relPath } = resolveWorkspacePath(projectRoot, String(args.path ?? ''));
      assertProviderPathAllowed(providerId, fullPath, relPath, providerLabel);
      const nextText = String(args.content ?? '');
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, nextText, 'utf8');
      return `Wrote ${relPath} (${Buffer.byteLength(nextText, 'utf8')} bytes).`;
    }
    if (name === 'edit_file') {
      const { fullPath, relPath } = resolveWorkspacePath(projectRoot, String(args.path ?? ''));
      assertProviderPathAllowed(providerId, fullPath, relPath, providerLabel);
      const oldSnippet = String(args.oldText ?? '');
      const newSnippet = String(args.newText ?? '');
      const oldText = fs.readFileSync(fullPath, 'utf8');
      if (!oldText.includes(oldSnippet)) throw new Error('oldText not found in file.');
      fs.writeFileSync(fullPath, oldText.replace(oldSnippet, newSnippet), 'utf8');
      return `Edited ${relPath}.`;
    }
    if (name === 'search_files') {
      const query = String(args.query ?? '').trim().toLowerCase();
      if (!query) throw new Error('query is required.');
      const { fullPath, relPath } = resolveWorkspacePath(projectRoot, typeof args.path === 'string' ? args.path : '.');
      assertProviderPathAllowed(providerId, fullPath, relPath, providerLabel);
      const validRoot = assertPathInAllowedRoots(projectRoot);
      const matches: string[] = [];
      const walk = (dir: string) => {
        if (matches.length >= 60) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (IGNORED_DIRS.has(entry.name)) continue;
          const p = path.join(dir, entry.name);
          const rel = path.relative(validRoot, p).replace(/\\/g, '/');
          if (findBlockedPathMatch(providerId, p, rel)) continue;
          if (entry.isDirectory()) {
            walk(p);
          } else if (entry.isFile()) {
            try {
              const st = fs.statSync(p);
              if (st.size > 512_000) continue;
              const text = fs.readFileSync(p, 'utf8');
              if (text.includes('\0')) continue;
              const lines = text.split(/\r?\n/);
              for (let i = 0; i < lines.length; i++) {
                const safeLine = redactToolOutput(lines[i], { filePath: rel, toolName: 'search_files', provider: providerLabel });
                if (safeLine.toLowerCase().includes(query)) {
                  matches.push(`${rel}:${i + 1}: ${safeLine.trim().slice(0, 140)}`);
                  if (matches.length >= 60) return;
                }
              }
            } catch { /* ignore unreadable */ }
          }
        }
      };
      walk(fullPath);
      return matches.join('\n') || 'No matches found.';
    }
    if (name === 'run_command') {
      const cmd = String(args.command ?? '').trim();
      if (!cmd) throw new Error('command is required.');
      const { fullPath } = resolveWorkspacePath(projectRoot, typeof args.cwd === 'string' ? args.cwd : '.');
      assertProviderCommandAllowed(providerId, cmd, fullPath, projectRoot, providerLabel);
      const res = await runShellCommand(cmd, fullPath, signal);
      const rawCombined = [res.stdout.trimEnd(), res.stderr.trimEnd()].filter(Boolean).join('\n');
      const combined = redactToolOutput(rawCombined, { command: cmd, toolName: 'run_command', provider: providerLabel });
      return `Exit code: ${res.exitCode ?? 'null'}\n${combined}`.trim();
    }
    throw new Error(`Unknown tool: ${name}`);
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : 'Tool execution failed'}`;
  }
}

type HistoryMsg =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }> }
  | { role: 'tool'; toolCallId: string; name: string; output: string };

export class ExternalSessionRuntime extends EventEmitter {
  readonly sessionId: string;
  readonly projectRoot: string;
  readonly mode = 'external' as const;
  private modelCompositeId: string | null;
  private status: 'idle' | 'running' | 'stopped' = 'idle';
  private turnActive = false;
  private executionMode: ExecutionMode = 'review';
  private disposed = false;
  private activeAssistantText = '';
  private activeThoughtText = '';
  private activeTools = new Map<string, Record<string, unknown>>();
  private activeToolMsgIds = new Map<string, string>();
  private pendingPermissions = new Map<number | string, { payload: Record<string, unknown>; resolve: (opt: string | null) => void }>();
  private allowAlwaysKinds = new Set<string>();
  private activePrompt: QueuedPrompt | null = null;
  private queue: QueuedPrompt[] = [];
  private abortController: AbortController | null = null;
  private permSeq = 1;

  constructor(sessionId: string, projectRoot: string, modelCompositeId: string | null) {
    super();
    this.sessionId = sessionId;
    this.projectRoot = projectRoot;
    this.modelCompositeId = modelCompositeId;
  }

  getStatus(): string {
    return this.status;
  }

  getQueueView(): QueueItemView[] {
    const items: QueueItemView[] = [];
    if (this.activePrompt) {
      items.push({
        id: this.activePrompt.id,
        text: this.activePrompt.text,
        attachmentNames: this.activePrompt.attachments.map((a) => a.name),
        status: 'running',
        createdAt: this.activePrompt.createdAt,
      });
    }
    for (const item of this.queue) {
      items.push({
        id: item.id,
        text: item.text,
        attachmentNames: item.attachments.map((a) => a.name),
        status: 'pending',
        createdAt: item.createdAt,
      });
    }
    return items;
  }

  getSnapshot() {
    if (this.status !== 'running' && this.pendingPermissions.size === 0 && !this.activePrompt && this.queue.length === 0) {
      return null;
    }
    return {
      stream: this.activeAssistantText,
      thought: this.activeThoughtText,
      tools: Object.fromEntries(this.activeTools.entries()),
      permissions: [...this.pendingPermissions.values()].map((p) => p.payload),
      executionMode: this.executionMode,
      queue: this.getQueueView(),
    };
  }

  private emitEvent(type: AcpEvent['type'], payload: Record<string, unknown>): void {
    this.emit('event', { type, sessionId: this.sessionId, payload } satisfies AcpEvent);
  }

  private updateDbStatus(status: 'idle' | 'running' | 'stopped'): void {
    this.status = status;
    getDb()
      .prepare('UPDATE agent_sessions SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, Date.now(), this.sessionId);
    this.emitEvent('status', { status, mode: 'external' });
  }

  private persistMessage(role: 'user' | 'assistant' | 'tool' | 'system', content: Record<string, unknown>): string {
    const id = crypto.randomUUID();
    getDb()
      .prepare('INSERT INTO agent_messages (id, agent_session_id, role, content_json, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, this.sessionId, role, JSON.stringify(content), Date.now());
    return id;
  }

  private updatePersistedMessage(messageId: string, content: Record<string, unknown>): void {
    getDb()
      .prepare('UPDATE agent_messages SET content_json = ? WHERE id = ? AND agent_session_id = ?')
      .run(JSON.stringify(content), messageId, this.sessionId);
  }

  private emitModels(): void {
    const catalog = listExternalCatalogModels();
    const currentId = this.modelCompositeId && catalog.some((m) => m.id === this.modelCompositeId)
      ? this.modelCompositeId
      : (catalog[0]?.id ?? null);
    this.emitEvent('models', {
      options: catalog.map((m) => ({ id: m.id, name: m.name })),
      currentId,
    });
  }

  async prepare(): Promise<void> {
    this.emitModels();
  }

  async setModel(modelId: string): Promise<void> {
    const resolved = resolveExternalModelSelection(modelId);
    if (!resolved) {
      this.emitEvent('model_error', { message: 'Selected external model is unavailable or disabled.' });
      return;
    }
    this.modelCompositeId = modelId;
    getDb()
      .prepare('UPDATE agent_sessions SET external_model_id = ?, updated_at = ? WHERE id = ?')
      .run(modelId, Date.now(), this.sessionId);
    recordSessionUsage(this.sessionId, { modelId: `${resolved.provider.name} · ${resolved.modelId}` });
    this.emitModels();
  }

  async setReasoning(_id: string): Promise<void> {
    // External providers use model defaults
  }

  setExecutionMode(mode: ExecutionMode): void {
    this.executionMode = mode;
    this.emitEvent('execution_mode', { mode });
  }

  queueModelSelection(modelId?: string): void {
    if (modelId) void this.setModel(modelId);
  }

  sendPermissionResponse(rpcId: number | string, optionId: string | null): void {
    const pending = this.pendingPermissions.get(rpcId);
    if (!pending) return;
    this.pendingPermissions.delete(rpcId);
    pending.resolve(optionId);
  }

  editQueuedPrompt(id: string, newText: string): void {
    const trimmed = newText.trim();
    const pending = this.queue.find((item) => item.id === id);
    if (pending && (trimmed || pending.attachments.length > 0)) {
      pending.text = trimmed;
      pending.delegation = undefined; // Consent was for the original message.
      this.emitEvent('queue_update', { items: this.getQueueView() });
    }
  }

  deleteQueuedPrompt(id: string): void {
    const idx = this.queue.findIndex((item) => item.id === id);
    if (idx !== -1) {
      this.queue.splice(idx, 1);
      this.emitEvent('queue_update', { items: this.getQueueView() });
    } else if (this.activePrompt?.id === id) {
      this.cancel();
    }
  }

  runQueuedPromptNow(id: string): void {
    if (this.disposed) return;
    const idx = this.queue.findIndex((item) => item.id === id);
    if (idx === -1) return;
    const [item] = this.queue.splice(idx, 1);
    this.queue.unshift(item);
    this.emitEvent('queue_update', { items: this.getQueueView() });
    if (this.turnActive) {
      this.cancel();
    } else {
      const next = this.queue.shift();
      if (next) {
        this.emitEvent('status', { status: 'running', mode: 'external', fromQueue: true });
        void this.executePrompt(next);
      }
    }
  }

  get delegation() { return this.activePrompt?.delegation; }

  async sendPrompt(text: string, attachments: PromptAttachment[] = [], delegation?: QueuedPrompt['delegation']): Promise<void> {
    const trimmed = text.trim();
    if ((!trimmed && attachments.length === 0) || this.disposed) return;
    const item: QueuedPrompt = { id: crypto.randomUUID(), text: trimmed, attachments, delegation, createdAt: Date.now() };
    if (this.turnActive) {
      if (this.queue.length >= 20) {
        this.emitEvent('error', { message: 'Queue limit reached (20 messages).' });
        return;
      }
      this.queue.push(item);
      this.emitEvent('queue_update', { items: this.getQueueView() });
      return;
    }
    await this.executePrompt(item);
  }

  private async executePrompt(item: QueuedPrompt): Promise<void> {
    this.turnActive = true;
    this.activePrompt = item;
    this.activeAssistantText = '';
    this.activeThoughtText = '';
    this.activeTools.clear();
    this.activeToolMsgIds.clear();
    this.emitEvent('queue_update', { items: this.getQueueView() });

    const persistedAttachments = item.attachments.map((att) => ({
      name: att.name,
      mimeType: att.mimeType,
      kind: att.kind,
      size: att.size,
      ...(att.kind === 'image' ? { previewUrl: `data:${att.mimeType};base64,${att.data}` } : {}),
    }));
    const userMsgId = this.persistMessage('user', {
      text: item.text,
      ...(persistedAttachments.length ? { attachments: persistedAttachments } : {}),
    });
    try {
      captureTurnCheckpoint({
        sessionId: this.sessionId,
        projectRoot: this.projectRoot,
        messageId: userMsgId,
        userPrompt: item.text,
      });
    } catch {
      // non-fatal
    }

    const titleUpdate = maybeAutoTitleSession(this.sessionId, item.text, item.attachments.map((a) => a.name));
    if (titleUpdate) this.emitEvent('session_title', { title: titleUpdate });

    this.updateDbStatus('running');
    this.abortController = new AbortController();

    try {
      const mainModel = this.modelCompositeId;
      const resolved = mainModel ? resolveExternalModelSelection(mainModel) : null;
      const fallback = !resolved && !item.delegation ? listExternalCatalogModels()[0] : null;
      const activeTarget = resolved ?? (fallback ? resolveExternalModelSelection(fallback.id) : null);
      if (!activeTarget) {
        throw new Error('No enabled external provider model is configured.');
      }
      recordSessionUsage(this.sessionId, { modelId: `${activeTarget.provider.name} · ${activeTarget.modelId}` });

      const reports = await item.delegation?.prepare(item.text);
      this.abortController.signal.throwIfAborted();
      if (item.delegation) {
        const current = mainModel && mainModel === this.modelCompositeId ? resolveExternalModelSelection(mainModel) : null;
        if (!current || current.provider.baseUrl !== activeTarget.provider.baseUrl || current.provider.apiKey !== activeTarget.provider.apiKey) {
          throw new Error('Selected main model changed. Please resend your message.');
        }
      }
      const handoff = consumeSessionHandoff(this.sessionId);
      const history = this.loadConversationHistory();
      if (reports && !item.text) history.push({ role: 'user', text: 'Please inspect the attached files.' });
      const lastBeforeHandoff = history[history.length - 1];
      if (handoff && lastBeforeHandoff?.role === 'user') {
        history[history.length - 1] = { role: 'user', text: `${handoff}${lastBeforeHandoff.text}` };
      }

      const attachmentText = item.attachments
        .filter((a) => a.kind === 'text')
        .map((a) => `\n\n--- Attached file: ${a.name} ---\n${redactToolOutput(a.data, { filePath: a.name, provider: activeTarget.provider.name })}`)
        .join('');
      const lastBeforeAttachment = history[history.length - 1];
      if (attachmentText && lastBeforeAttachment?.role === 'user') {
        history[history.length - 1] = { role: 'user', text: `${lastBeforeAttachment.text}${attachmentText}` };
      }

      const isRestScripts = isRestScriptsWorkspace(this.projectRoot);
      const lastTurn = history[history.length - 1];
      if (reports && lastTurn?.role === 'user') lastTurn.text += `\n\n${reports}`;
      if (isRestScripts && lastTurn?.role === 'user') {
        history[history.length - 1] = { role: 'user', text: wrapRestAiPrompt(this.projectRoot, lastTurn.text) };
      }

      const systemPrompt = isRestScripts
        ? [
            buildRestAiPolicyPrompt(this.projectRoot),
            'Use the provided tools (list_dir, read_file, write_file, edit_file, search_files, run_command) strictly inside this script directory for API test scripts only.',
            'Always use project-relative paths. Never run commands that touch or inspect the host system.',
          ].join('\n\n')
        : [
            `You are a coding assistant working in project directory "${this.projectRoot}".`,
            this.executionMode === 'plan'
              ? 'PLAN MODE (READ-ONLY): You may only inspect files and search the codebase. Do NOT write, edit, or execute mutating commands. Produce a clear step-by-step plan.'
              : 'Use the provided tools (list_dir, read_file, write_file, edit_file, search_files, run_command) to inspect files, make edits, and verify changes.',
            'Always use project-relative paths. Keep edits minimal and accurate.',
          ].join('\n');

      const MAX_TOOL_STEPS = 80;
      let hitStepLimit = false;
      let modifiedFiles = false;
      let verifyRetries = 0;
      for (let step = 0; step < MAX_TOOL_STEPS; step++) {
        if (this.abortController.signal.aborted || this.disposed) break;

        const turnResult = activeTarget.provider.apiFormat === 'anthropic-messages'
          ? await this.callAnthropic(activeTarget.provider.baseUrl, activeTarget.provider.apiKey, activeTarget.modelId, systemPrompt, history, this.abortController.signal)
          : await this.callOpenAi(activeTarget.provider.baseUrl, activeTarget.provider.apiKey, activeTarget.modelId, systemPrompt, history, this.abortController.signal);

        if (turnResult.text) {
          this.activeAssistantText += turnResult.text;
        }

        if (!turnResult.toolCalls.length) {
          if (modifiedFiles && this.executionMode !== 'plan' && !isRestScripts && verifyRetries < 2) {
            const projectHook = getDb()
              .prepare('SELECT verify_command, auto_verify FROM projects WHERE root_path = ?')
              .get(this.projectRoot) as { verify_command?: string; auto_verify?: number } | undefined;
            const verifyCmd = projectHook?.verify_command?.trim() ?? '';
            if (projectHook?.auto_verify === 1 && verifyCmd) {
              const verifyToolId = `verify-${verifyRetries + 1}`;
              this.emitEvent('tool_call', {
                toolCall: {
                  id: verifyToolId,
                  name: 'verify_hook',
                  status: 'running',
                  input: { command: verifyCmd },
                },
              });
              try {
                const res = await runProjectVerification(this.projectRoot, verifyCmd, this.abortController.signal);
                this.emitEvent('tool_call', {
                  toolCall: {
                    id: verifyToolId,
                    name: 'verify_hook',
                    status: res.ok ? 'completed' : 'error',
                    input: { command: verifyCmd },
                    output: res.output || (res.ok ? `Passed (${res.durationMs}ms)` : `Exited with code ${res.exitCode}`),
                  },
                });
                if (!res.ok) {
                  verifyRetries++;
                  modifiedFiles = false;
                  history.push({ role: 'assistant', text: turnResult.text || 'Completed edits.' });
                  history.push({
                    role: 'user',
                    text: `Verification command "${res.command}" failed (exit ${res.exitCode}):\n${res.output.slice(0, 4000)}\n\nPlease fix the errors and verify again.`,
                  });
                  continue;
                }
              } catch (verifyErr) {
                this.emitEvent('tool_call', {
                  toolCall: {
                    id: verifyToolId,
                    name: 'verify_hook',
                    status: 'error',
                    input: { command: verifyCmd },
                    output: verifyErr instanceof Error ? verifyErr.message : 'Verification failed',
                  },
                });
              }
            }
          }
          break;
        }

        if (step === MAX_TOOL_STEPS - 1) {
          hitStepLimit = true;
        }

        history.push({ role: 'assistant', text: turnResult.text, toolCalls: turnResult.toolCalls });

        for (const call of turnResult.toolCalls) {
          if (this.abortController.signal.aborted || this.disposed) break;
          if (call.name === 'write_file' || call.name === 'edit_file') {
            modifiedFiles = true;
          }
          const output = await this.executeToolCall(call.id, call.name, call.args, this.abortController.signal, activeTarget.provider.id, activeTarget.provider.name);
          history.push({ role: 'tool', toolCallId: call.id, name: call.name, output });
        }
      }

      if (hitStepLimit && !this.abortController.signal.aborted && !this.disposed) {
        const notice = `\n\n> Reached the maximum of ${MAX_TOOL_STEPS} tool-call steps for a single turn. Reply **"continue"** to keep going.`;
        this.activeAssistantText += notice;
        this.emitEvent('message_chunk', { text: notice });
      }

      if (this.activeAssistantText) {
        this.persistMessage('assistant', { text: this.activeAssistantText });
      }
      this.updateDbStatus('idle');
      this.emitEvent('turn_complete', {});
    } catch (err) {
      if (!this.disposed) {
        const msg = err instanceof Error && err.name === 'AbortError'
          ? 'Cancelled.'
          : err instanceof Error ? err.message : 'External provider request failed.';
        if (this.activeAssistantText) {
          this.persistMessage('assistant', { text: this.activeAssistantText });
        }
        this.persistMessage('system', { error: msg });
        this.updateDbStatus('idle');
        this.emitEvent('error', { message: msg });
      }
    } finally {
      item.delegation?.stop();
      this.turnActive = false;
      this.activePrompt = null;
      this.abortController = null;
      this.pendingPermissions.clear();
      this.emitEvent('queue_update', { items: this.getQueueView() });
      const next = this.queue.shift();
      if (next && !this.disposed) {
        this.emitEvent('status', { status: 'running', mode: 'external', fromQueue: true });
        void this.executePrompt(next);
      }
    }
  }

  private loadConversationHistory(): HistoryMsg[] {
    const db = getDb();
    const sessionMeta = db
      .prepare('SELECT compacted_summary, compacted_at FROM agent_sessions WHERE id = ?')
      .get(this.sessionId) as { compacted_summary: string | null; compacted_at: number | null } | undefined;
    const since = sessionMeta?.compacted_at ?? 0;

    const rows = db
      .prepare("SELECT role, content_json FROM agent_messages WHERE agent_session_id = ? AND role IN ('user', 'assistant') AND created_at > ? ORDER BY created_at DESC LIMIT 30")
      .all(this.sessionId, since) as Array<{ role: 'user' | 'assistant'; content_json: string }>;
    rows.reverse();
    const out: HistoryMsg[] = [];
    if (sessionMeta?.compacted_summary?.trim()) {
      out.push({
        role: 'assistant',
        text: `[Compacted Context Summary]\n${sessionMeta.compacted_summary.trim()}`,
      });
    }
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.content_json) as { text?: unknown };
        const text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
        if (text) out.push({ role: row.role, text });
      } catch {
        // Skip malformed rows
      }
    }
    return out;
  }

  private async requestPermission(toolId: string, kind: string, title: string, rawInput: Record<string, unknown>, locations: Array<{ path: string; line?: number }>): Promise<boolean> {
    if (this.executionMode === 'turbo' || this.allowAlwaysKinds.has(kind)) return true;
    const rpcId = `ext-perm-${this.permSeq++}`;
    const payload = {
      rpcId,
      toolCall: { toolCallId: toolId, title, kind, rawInput, locations },
      options: [
        { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'allow_always', name: `Always allow ${kind}`, kind: 'allow_always' },
      ],
    };
    this.emitEvent('permission_request', payload);
    const chosen = await new Promise<string | null>((resolve) => {
      this.pendingPermissions.set(rpcId, { payload, resolve });
    });
    if (chosen === 'allow_always') this.allowAlwaysKinds.add(kind);
    return chosen === 'allow_once' || chosen === 'allow_always';
  }

  private upsertToolMessage(toolId: string, payload: Record<string, unknown>, isUpdate: boolean): void {
    this.activeTools.set(toolId, payload);
    this.emitEvent(isUpdate ? 'tool_call_update' : 'tool_call', payload);
    const existingId = this.activeToolMsgIds.get(toolId);
    if (existingId) {
      this.updatePersistedMessage(existingId, payload);
    } else {
      const msgId = this.persistMessage('tool', payload);
      this.activeToolMsgIds.set(toolId, msgId);
    }
  }

  private async executeToolCall(toolId: string, name: string, args: Record<string, unknown>, signal: AbortSignal, providerId?: string, providerLabel?: string): Promise<string> {
    const kind = toolKindForName(name);
    const title = toolTitleForCall(name, args);
    const locations: Array<{ path: string; line?: number }> = [];
    if (typeof args.path === 'string' && args.path.trim()) {
      locations.push({
        path: args.path.trim(),
        ...(typeof args.startLine === 'number' ? { line: args.startLine } : {}),
      });
    }

    const basePayload: Record<string, unknown> = {
      type: 'tool_call',
      toolCallId: toolId,
      kind,
      title,
      status: 'in_progress',
      rawInput: args,
      ...(locations.length ? { locations } : {}),
    };
    this.upsertToolMessage(toolId, basePayload, false);

    try {
      if (name === 'run_command') {
        const cmd = String(args.command ?? '').trim();
        if (cmd) {
          const { fullPath } = resolveWorkspacePath(this.projectRoot, typeof args.cwd === 'string' ? args.cwd : '.');
          assertProviderCommandAllowed(providerId, cmd, fullPath, this.projectRoot, providerLabel);
        }
      } else if (name === 'list_dir' || name === 'search_files' || name === 'read_file' || name === 'write_file' || name === 'edit_file') {
        const targetArg = typeof args.path === 'string' ? args.path : (name === 'list_dir' || name === 'search_files' ? '.' : '');
        if (targetArg) {
          const { fullPath, relPath } = resolveWorkspacePath(this.projectRoot, targetArg);
          assertProviderPathAllowed(providerId, fullPath, relPath, providerLabel);
        }
      }
    } catch (policyErr) {
      const msg = policyErr instanceof Error ? policyErr.message : 'Access denied by provider path policy.';
      this.upsertToolMessage(toolId, { ...basePayload, status: 'failed', content: [{ type: 'text', text: msg }] }, true);
      return `Error: ${msg}`;
    }

    if (name === 'write_file' || name === 'edit_file' || name === 'run_command') {
      if (this.executionMode === 'plan') {
        const blockedMsg = 'Blocked: Plan mode is read-only. Switch to Review or Turbo mode to modify files or run commands.';
        this.upsertToolMessage(toolId, { ...basePayload, status: 'failed', content: [{ type: 'text', text: blockedMsg }] }, true);
        return blockedMsg;
      }
      const allowed = await this.requestPermission(toolId, kind, title, args, locations);
      if (!allowed) {
        this.upsertToolMessage(toolId, { ...basePayload, status: 'denied', content: [{ type: 'text', text: 'Permission denied by user.' }] }, true);
        return 'Error: Permission denied by user.';
      }
    }

    try {
      let output = '';
      const content: unknown[] = [];

      if (name === 'list_dir') {
        const { fullPath, relPath } = resolveWorkspacePath(this.projectRoot, typeof args.path === 'string' ? args.path : '.');
        const maxDepth = Math.min(3, Math.max(1, Number(args.maxDepth) || 2));
        const lines: string[] = [];
        const walk = (dir: string, depth: number, prefix: string) => {
          if (lines.length >= 250) return;
          const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
          for (const entry of entries) {
            if (IGNORED_DIRS.has(entry.name)) continue;
            const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
            if (findBlockedPathMatch(providerId, path.join(dir, entry.name), rel)) continue;
            lines.push(entry.isDirectory() ? `${rel}/` : rel);
            if (lines.length >= 250) return;
            if (entry.isDirectory() && depth < maxDepth) {
              walk(path.join(dir, entry.name), depth + 1, rel);
            }
          }
        };
        walk(fullPath, 1, relPath === '.' ? '' : relPath);
        output = lines.join('\n') || '(empty directory)';
        content.push({ type: 'text', text: output });
      } else if (name === 'read_file') {
        const { fullPath, relPath } = resolveWorkspacePath(this.projectRoot, String(args.path ?? ''));
        const stat = fs.statSync(fullPath);
        if (!stat.isFile() || stat.size > 512_000) throw new Error('File is missing or larger than 500 KB.');
        const allLines = fs.readFileSync(fullPath, 'utf8').split(/\r?\n/);
        const start = Math.max(1, Number(args.startLine) || 1);
        const end = Math.min(allLines.length, Number(args.endLine) || Math.min(allLines.length, start + 299));
        output = redactToolOutput(
          allLines.slice(start - 1, end).map((l, idx) => `${start + idx}: ${l}`).join('\n'),
          { filePath: relPath, toolName: 'read_file', provider: providerLabel },
        );
        content.push({ type: 'text', text: output });
      } else if (name === 'write_file') {
        const { fullPath, relPath } = resolveWorkspacePath(this.projectRoot, String(args.path ?? ''));
        const nextText = String(args.content ?? '');
        const oldText = fs.existsSync(fullPath) && fs.statSync(fullPath).isFile() ? fs.readFileSync(fullPath, 'utf8') : '';
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        fs.writeFileSync(fullPath, nextText, 'utf8');
        output = `Wrote ${relPath} (${Buffer.byteLength(nextText, 'utf8')} bytes).`;
        content.push({
          type: 'diff',
          path: relPath,
          oldText: redactToolOutput(oldText, { filePath: relPath, provider: providerLabel }),
          newText: redactToolOutput(nextText, { filePath: relPath, provider: providerLabel }),
        });
      } else if (name === 'edit_file') {
        const { fullPath, relPath } = resolveWorkspacePath(this.projectRoot, String(args.path ?? ''));
        const oldSnippet = String(args.oldText ?? '');
        const newSnippet = String(args.newText ?? '');
        const oldText = fs.readFileSync(fullPath, 'utf8');
        if (!oldText.includes(oldSnippet)) throw new Error('oldText not found in file.');
        const newText = oldText.replace(oldSnippet, newSnippet);
        fs.writeFileSync(fullPath, newText, 'utf8');
        output = `Edited ${relPath}.`;
        content.push({
          type: 'diff',
          path: relPath,
          oldText: redactToolOutput(oldText, { filePath: relPath, provider: providerLabel }),
          newText: redactToolOutput(newText, { filePath: relPath, provider: providerLabel }),
        });
      } else if (name === 'search_files') {
        const query = String(args.query ?? '').trim().toLowerCase();
        if (!query) throw new Error('query is required.');
        const { fullPath } = resolveWorkspacePath(this.projectRoot, typeof args.path === 'string' ? args.path : '.');
        const validRoot = assertPathInAllowedRoots(this.projectRoot);
        const matches: string[] = [];
        const walk = (dir: string) => {
          if (matches.length >= 60) return;
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (IGNORED_DIRS.has(entry.name)) continue;
            const p = path.join(dir, entry.name);
            const rel = path.relative(validRoot, p).replace(/\\/g, '/');
            if (findBlockedPathMatch(providerId, p, rel)) continue;
            if (entry.isDirectory()) {
              walk(p);
            } else if (entry.isFile()) {
              try {
                const st = fs.statSync(p);
                if (st.size > 512_000) continue;
                const text = fs.readFileSync(p, 'utf8');
                if (text.includes('\0')) continue;
                const lines = text.split(/\r?\n/);
                for (let i = 0; i < lines.length; i++) {
                  const safeLine = redactToolOutput(lines[i], { filePath: rel, toolName: 'search_files', provider: providerLabel });
                  if (safeLine.toLowerCase().includes(query)) {
                    matches.push(`${rel}:${i + 1}: ${safeLine.trim().slice(0, 140)}`);
                    if (matches.length >= 60) return;
                  }
                }
              } catch { /* ignore unreadable */ }
            }
          }
        };
        walk(fullPath);
        output = matches.join('\n') || 'No matches found.';
        content.push({ type: 'text', text: output });
      } else if (name === 'run_command') {
        const cmd = String(args.command ?? '').trim();
        if (!cmd) throw new Error('command is required.');
        const { fullPath } = resolveWorkspacePath(this.projectRoot, typeof args.cwd === 'string' ? args.cwd : '.');
        const res = await runShellCommand(cmd, fullPath, signal);
        const rawCombined = [res.stdout.trimEnd(), res.stderr.trimEnd()].filter(Boolean).join('\n');
        const combined = redactToolOutput(rawCombined, { command: cmd, toolName: 'run_command', provider: providerLabel });
        output = `Exit code: ${res.exitCode ?? 'null'}\n${combined}`.trim();
        if (combined) content.push({ type: 'text', text: combined.slice(0, 6000) });
        if (res.exitCode !== 0) {
          this.upsertToolMessage(toolId, {
            ...basePayload,
            status: 'failed',
            content,
            rawOutput: {
              ...res,
              stdout: redactToolOutput(res.stdout, { command: cmd, toolName: 'run_command', provider: providerLabel }),
              stderr: redactToolOutput(res.stderr, { command: cmd, toolName: 'run_command', provider: providerLabel }),
            },
          }, true);
          return output;
        }
      } else {
        throw new Error(`Unknown tool: ${name}`);
      }

      this.upsertToolMessage(toolId, { ...basePayload, status: 'completed', content }, true);
      return output;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Tool execution failed';
      this.upsertToolMessage(toolId, { ...basePayload, status: 'failed', content: [{ type: 'text', text: message }] }, true);
      return `Error: ${message}`;
    }
  }

  private async callOpenAi(
    baseUrl: string,
    apiKey: string,
    model: string,
    systemPrompt: string,
    history: HistoryMsg[],
    signal: AbortSignal,
  ): Promise<{ text: string; toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> }> {
    const messages: Array<Record<string, unknown>> = [{ role: 'system', content: systemPrompt }];
    for (const msg of history) {
      if (msg.role === 'user') {
        messages.push({ role: 'user', content: msg.text });
      } else if (msg.role === 'assistant') {
        messages.push({
          role: 'assistant',
          content: msg.text || null,
          ...(msg.toolCalls?.length ? {
            tool_calls: msg.toolCalls.map((tc) => ({
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: JSON.stringify(tc.args) },
            })),
          } : {}),
        });
      } else {
        messages.push({ role: 'tool', tool_call_id: msg.toolCallId, content: msg.output });
      }
    }

    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;

    const activeTools = this.executionMode === 'plan'
      ? CODING_TOOLS.filter((t) => t.name === 'list_dir' || t.name === 'read_file' || t.name === 'search_files')
      : CODING_TOOLS;
    const toolsPayload = activeTools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    let res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model,
        stream: true,
        stream_options: { include_usage: true },
        messages,
        tools: toolsPayload,
      }),
    });
    if (res.status === 400) {
      res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify({
          model,
          stream: true,
          messages,
          tools: toolsPayload,
        }),
      });
    }
    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}${errText ? `: ${errText.slice(0, 240)}` : ''}`);
    }

    let text = '';
    let addInputTokens = 0;
    let addOutputTokens = 0;
    const toolMap = new Map<number, { id: string; name: string; argsJson: string }>();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try {
          const chunk = JSON.parse(data) as {
            choices?: Array<{
              delta?: {
                content?: string;
                tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
              };
            }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number; input_tokens?: number; output_tokens?: number };
          };
          if (chunk.usage) {
            const p = chunk.usage.prompt_tokens ?? chunk.usage.input_tokens;
            const c = chunk.usage.completion_tokens ?? chunk.usage.output_tokens;
            if (typeof p === 'number' && Number.isFinite(p) && p > 0) addInputTokens = Math.max(addInputTokens, Math.floor(p));
            if (typeof c === 'number' && Number.isFinite(c) && c > 0) addOutputTokens = Math.max(addOutputTokens, Math.floor(c));
          }
          const delta = chunk.choices?.[0]?.delta;
          if (!delta) continue;
          if (typeof delta.content === 'string' && delta.content) {
            text += delta.content;
            this.emitEvent('message_chunk', { text: delta.content });
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              const cur = toolMap.get(idx) ?? { id: tc.id || `call_${idx}_${Date.now()}`, name: '', argsJson: '' };
              if (tc.id) cur.id = tc.id;
              if (tc.function?.name) cur.name += tc.function.name;
              if (tc.function?.arguments) cur.argsJson += tc.function.arguments;
              toolMap.set(idx, cur);
            }
          }
        } catch { /* ignore malformed SSE chunk */ }
      }
    }

    const toolCalls = [...toolMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, tc]) => {
        let args: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(tc.argsJson || '{}');
          if (parsed && typeof parsed === 'object') args = parsed as Record<string, unknown>;
        } catch { /* fallback empty */ }
        return { id: tc.id, name: tc.name, args };
      })
      .filter((tc) => tc.name);

    if (addInputTokens > 0 || addOutputTokens > 0) {
      recordSessionUsage(this.sessionId, { addInputTokens, addOutputTokens });
    }

    return { text, toolCalls };
  }

  private async callAnthropic(
    baseUrl: string,
    apiKey: string,
    model: string,
    systemPrompt: string,
    history: HistoryMsg[],
    signal: AbortSignal,
  ): Promise<{ text: string; toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> }> {
    const messages: Array<{ role: 'user' | 'assistant'; content: unknown }> = [];
    for (const msg of history) {
      if (msg.role === 'user') {
        messages.push({ role: 'user', content: msg.text });
      } else if (msg.role === 'assistant') {
        const blocks: unknown[] = [];
        if (msg.text) blocks.push({ type: 'text', text: msg.text });
        for (const tc of msg.toolCalls ?? []) {
          blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.args });
        }
        messages.push({ role: 'assistant', content: blocks });
      } else {
        const last = messages[messages.length - 1];
        const resultBlock = { type: 'tool_result', tool_use_id: msg.toolCallId, content: msg.output };
        if (last?.role === 'user' && Array.isArray(last.content)) {
          (last.content as unknown[]).push(resultBlock);
        } else {
          messages.push({ role: 'user', content: [resultBlock] });
        }
      }
    }

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
    };
    if (apiKey) headers['x-api-key'] = apiKey;

    const res = await fetch(`${baseUrl}/messages`, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model,
        max_tokens: 8192,
        stream: true,
        system: systemPrompt,
        messages,
        tools: (this.executionMode === 'plan'
          ? CODING_TOOLS.filter((t) => t.name === 'list_dir' || t.name === 'read_file' || t.name === 'search_files')
          : CODING_TOOLS
        ).map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
      }),
    });
    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}${errText ? `: ${errText.slice(0, 240)}` : ''}`);
    }

    let text = '';
    let addInputTokens = 0;
    let addOutputTokens = 0;
    const blocks = new Map<number, { type: string; id: string; name: string; inputJson: string }>();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        try {
          const ev = JSON.parse(data) as {
            type?: string;
            index?: number;
            message?: { usage?: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } };
            usage?: { input_tokens?: number; output_tokens?: number };
            content_block?: { type?: string; id?: string; name?: string };
            delta?: { type?: string; text?: string; partial_json?: string };
          };
          if (ev.type === 'message_start' && ev.message?.usage) {
            const u = ev.message.usage;
            const totalIn =
              (typeof u.input_tokens === 'number' && Number.isFinite(u.input_tokens) ? u.input_tokens : 0) +
              (typeof u.cache_read_input_tokens === 'number' && Number.isFinite(u.cache_read_input_tokens) ? u.cache_read_input_tokens : 0) +
              (typeof u.cache_creation_input_tokens === 'number' && Number.isFinite(u.cache_creation_input_tokens) ? u.cache_creation_input_tokens : 0);
            if (totalIn > 0) addInputTokens = Math.max(addInputTokens, Math.floor(totalIn));
          } else if (ev.type === 'message_delta' && ev.usage) {
            if (typeof ev.usage.input_tokens === 'number' && Number.isFinite(ev.usage.input_tokens) && ev.usage.input_tokens > 0) {
              addInputTokens = Math.max(addInputTokens, Math.floor(ev.usage.input_tokens));
            }
            if (typeof ev.usage.output_tokens === 'number' && Number.isFinite(ev.usage.output_tokens) && ev.usage.output_tokens > 0) {
              addOutputTokens = Math.max(addOutputTokens, Math.floor(ev.usage.output_tokens));
            }
          } else if (ev.type === 'content_block_start' && ev.index !== undefined && ev.content_block?.type === 'tool_use') {
            blocks.set(ev.index, {
              type: 'tool_use',
              id: ev.content_block.id || `tool_${ev.index}`,
              name: ev.content_block.name || '',
              inputJson: '',
            });
          } else if (ev.type === 'content_block_delta' && ev.delta) {
            if (ev.delta.type === 'text_delta' && ev.delta.text) {
              text += ev.delta.text;
              this.emitEvent('message_chunk', { text: ev.delta.text });
            } else if (ev.delta.type === 'input_json_delta' && ev.delta.partial_json && ev.index !== undefined) {
              const blk = blocks.get(ev.index);
              if (blk) blk.inputJson += ev.delta.partial_json;
            }
          }
        } catch { /* ignore malformed SSE chunk */ }
      }
    }

    const toolCalls = [...blocks.values()]
      .filter((b) => b.name)
      .map((b) => {
        let args: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(b.inputJson || '{}');
          if (parsed && typeof parsed === 'object') args = parsed as Record<string, unknown>;
        } catch { /* fallback */ }
        return { id: b.id, name: b.name, args };
      });

    if (addInputTokens > 0 || addOutputTokens > 0) {
      recordSessionUsage(this.sessionId, { addInputTokens, addOutputTokens });
    }

    return { text, toolCalls };
  }

  cancel(): void {
    this.delegation?.stop();
    this.abortController?.abort();
    for (const pending of this.pendingPermissions.values()) {
      pending.resolve(null);
    }
    this.pendingPermissions.clear();
  }

  stop(): void {
    this.disposed = true;
    this.cancel();
    if (this.status === 'running') {
      this.updateDbStatus('stopped');
    }
  }
}

class ExternalManager {
  private runtimes = new Map<string, ExternalSessionRuntime>();

  getOrCreate(sessionId: string, userId: string): ExternalSessionRuntime | null {
    const existing = this.runtimes.get(sessionId);
    if (existing) return existing;
    const row = getDb()
      .prepare(
        `SELECT s.id, s.external_model_id, p.root_path
         FROM agent_sessions s
         JOIN projects p ON p.id = s.project_id
         WHERE s.id = ? AND s.user_id = ? AND s.mode = 'external'`,
      )
      .get(sessionId, userId) as { id: string; external_model_id: string | null; root_path: string } | undefined;
    if (!row) return null;
    const runtime = new ExternalSessionRuntime(row.id, row.root_path, row.external_model_id);
    this.runtimes.set(sessionId, runtime);
    return runtime;
  }

  getLiveStatus(sessionId: string): string | null {
    return this.runtimes.get(sessionId)?.getStatus() ?? null;
  }

  stopSession(sessionId: string): void {
    const rt = this.runtimes.get(sessionId);
    if (rt) {
      rt.stop();
      this.runtimes.delete(sessionId);
    }
  }

  stopAll(): void {
    for (const rt of this.runtimes.values()) rt.stop();
    this.runtimes.clear();
  }
}

export const externalManager = new ExternalManager();
