import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { AcpEvent, ExecutionMode, PromptAttachment, QueueItemView, QueuedPrompt } from '../antigravity/acp-bridge.js';
import { captureTurnCheckpoint } from '../antigravity/session-checkpoints.js';
import { consumeSessionHandoff } from '../antigravity/session-handoff.js';
import { maybeAutoTitleSession } from '../antigravity/session-title.js';
import { getDb, recordSessionUsage } from '../db/index.js';
import { assertPathInAllowedRoots } from '../projects/fs-safe.js';
import { redactToolOutput } from '../security/toolcall-redaction.js';
import { listOpenCodeModels, runOpenCode } from './opencode-worker.js';

export class OpenCodeSessionRuntime extends EventEmitter {
  readonly sessionId: string;
  readonly projectRoot: string;
  readonly mode = 'opencode' as const;
  private modelId: string | null;
  private status: 'idle' | 'running' | 'stopped' = 'idle';
  private turnActive = false;
  private disposed = false;
  private activeAssistantText = '';
  private activeTools = new Map<string, Record<string, unknown>>();
  private activeToolMsgIds = new Map<string, string>();
  private activePrompt: QueuedPrompt | null = null;
  private queue: QueuedPrompt[] = [];
  private abortController: AbortController | null = null;

  constructor(sessionId: string, projectRoot: string, modelId: string | null) {
    super();
    this.sessionId = sessionId;
    this.projectRoot = projectRoot;
    this.modelId = modelId;
  }

  getStatus(): string {
    return this.status;
  }

  getSnapshot(): Record<string, unknown> {
    return {
      status: this.status,
      mode: this.mode,
      activeText: this.activeAssistantText,
      activeTools: [...this.activeTools.values()],
      queue: this.getQueueView(),
    };
  }

  getQueueView(): QueueItemView[] {
    return this.queue.map((item) => ({
      id: item.id,
      text: item.text,
      attachmentNames: item.attachments.map((a) => a.name),
      status: 'pending' as const,
      createdAt: item.createdAt,
    }));
  }

  get delegation() {
    return this.activePrompt?.delegation;
  }

  async prepare(): Promise<void> {
    await this.emitModels();
  }

  async setModel(modelId: string): Promise<void> {
    const clean = modelId.replace(/^opencode:/, '').trim();
    if (!clean) return;
    this.modelId = clean;
    getDb().prepare('UPDATE agent_sessions SET model_id = ?, updated_at = ? WHERE id = ?')
      .run(clean, Date.now(), this.sessionId);
    await this.emitModels();
  }

  setExecutionMode(_mode: ExecutionMode): void {
    // OpenCode CLI manages its own execution loop per invocation.
  }

  setReasoning(_reasoningId: string): void {
    // Not exposed per-flag on OpenCode CLI run.
  }

  respondPermission(_rpcId: number | string, _optionId: string | null): void {
    // Not used by OpenCode CLI runtime.
  }

  sendPermissionResponse(_rpcId: number | string, _optionId: string | null): void {
    // Not used by OpenCode CLI runtime.
  }

  queueModelSelection(modelId?: string, _reasoningId?: string): void {
    if (modelId) void this.setModel(modelId);
  }

  private async emitModels(): Promise<void> {
    const catalog = await listOpenCodeModels().catch(() => []);
    this.emitEvent('models', {
      options: catalog.map((m) => ({ id: m.modelId, name: m.name, description: m.description })),
      currentId: this.modelId ?? catalog[0]?.modelId ?? null,
    });
  }

  private emitEvent(type: AcpEvent['type'], payload: Record<string, unknown>): void {
    if (this.disposed) return;
    const evt: AcpEvent = { type, sessionId: this.sessionId, payload };
    this.emit('event', evt);
  }

  private updateDbStatus(status: 'idle' | 'running' | 'stopped'): void {
    this.status = status;
    try {
      getDb().prepare('UPDATE agent_sessions SET status = ?, updated_at = ? WHERE id = ?')
        .run(status, Date.now(), this.sessionId);
    } catch { /* ignore */ }
  }

  private persistMessage(role: 'user' | 'assistant' | 'tool' | 'system', content: Record<string, unknown>): string {
    const id = crypto.randomUUID();
    getDb()
      .prepare('INSERT INTO agent_messages (id, agent_session_id, role, content_json, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, this.sessionId, role, JSON.stringify(content), Date.now());
    return id;
  }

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

  editQueueItem(id: string, text: string): boolean {
    const target = this.queue.find((q) => q.id === id);
    if (!target) return false;
    target.text = text.trim();
    this.emitEvent('queue_update', { items: this.getQueueView() });
    return true;
  }

  removeQueueItem(id: string): boolean {
    const idx = this.queue.findIndex((q) => q.id === id);
    if (idx < 0) return false;
    this.queue.splice(idx, 1);
    this.emitEvent('queue_update', { items: this.getQueueView() });
    return true;
  }

  runQueueItemNow(id: string): boolean {
    const idx = this.queue.findIndex((q) => q.id === id);
    if (idx < 0) return false;
    const [picked] = this.queue.splice(idx, 1);
    this.queue.unshift(picked);
    this.emitEvent('queue_update', { items: this.getQueueView() });
    if (this.turnActive) this.cancelTurn();
    else {
      const next = this.queue.shift();
      if (next) void this.executePrompt(next);
    }
    return true;
  }

  editQueuedPrompt(id: string, text: string): boolean {
    return this.editQueueItem(id, text);
  }

  deleteQueuedPrompt(id: string): boolean {
    return this.removeQueueItem(id);
  }

  runQueuedPromptNow(id: string): boolean {
    return this.runQueueItemNow(id);
  }

  cancel(): void {
    this.cancelTurn();
  }

  cancelTurn(): void {
    this.activePrompt?.delegation?.stop();
    this.abortController?.abort();
  }

  private async executePrompt(item: QueuedPrompt): Promise<void> {
    this.turnActive = true;
    this.activePrompt = item;
    this.activeAssistantText = '';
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
    } catch { /* non-fatal */ }

    const titleUpdate = maybeAutoTitleSession(this.sessionId, item.text, item.attachments.map((a) => a.name));
    if (titleUpdate) this.emitEvent('session_title', { title: titleUpdate });

    this.updateDbStatus('running');
    this.emitEvent('status', { status: 'running', mode: 'opencode' });
    this.abortController = new AbortController();

    try {
      const catalog = await listOpenCodeModels().catch(() => []);
      const targetModelId = this.modelId || catalog[0]?.modelId;
      if (!targetModelId) {
        throw new Error('No OpenCode CLI models available.');
      }
      recordSessionUsage(this.sessionId, { modelId: targetModelId });

      const handoff = consumeSessionHandoff(this.sessionId);
      const attachmentText = item.attachments
        .filter((a) => a.kind === 'text')
        .map((a) => `\n\n--- Attached file: ${a.name} ---\n${redactToolOutput(a.data, { filePath: a.name, provider: 'OpenCode CLI' })}`)
        .join('');
      const reports = await item.delegation?.prepare(item.text);
      const prompt = [handoff, item.text, attachmentText, reports].filter(Boolean).join('\n\n').trim() || 'Continue.';

      const output = await runOpenCode({
        user: { id: 'system', username: 'opencode', role: 'admin', sessionId: this.sessionId, permissions: { chat: true, chatRest: true, rest: false, db: false, ssh: false } },
        root: this.projectRoot,
        model: { id: `opencode:${targetModelId}`, name: targetModelId, provider: 'opencode', modelId: targetModelId },
        task: prompt,
        signal: this.abortController.signal,
        sessionId: this.sessionId,
        onProgress: (step) => {
          const toolId = `opencode-${this.activeTools.size + 1}`;
          const payload = {
            type: 'tool_call',
            toolCallId: toolId,
            kind: 'other',
            title: step,
            status: 'completed',
          };
          this.activeTools.set(toolId, payload);
          this.emitEvent('tool_call', payload);
        },
      });

      this.activeAssistantText = output;
      this.emitEvent('message_chunk', { text: output });
      this.persistMessage('assistant', { text: output });
      this.updateDbStatus('idle');
      this.emitEvent('turn_complete', {});
    } catch (err) {
      if (!this.disposed) {
        const msg = this.abortController?.signal.aborted
          ? 'Cancelled.'
          : err instanceof Error ? err.message : 'OpenCode CLI failed.';
        this.persistMessage('system', { error: msg });
        this.updateDbStatus('idle');
        this.emitEvent('turn_complete', { cancelled: Boolean(this.abortController?.signal.aborted) });
        if (!this.abortController?.signal.aborted) {
          this.emitEvent('error', { message: msg });
        }
      }
    } finally {
      this.turnActive = false;
      this.activePrompt = null;
      this.abortController = null;
      if (!this.disposed && this.queue.length > 0) {
        const next = this.queue.shift();
        if (next) {
          this.emitEvent('status', { status: 'running', mode: 'opencode', fromQueue: true });
          void this.executePrompt(next);
        }
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.abortController?.abort();
    this.updateDbStatus('idle');
    this.removeAllListeners();
  }
}

class OpenCodeSessionManager {
  private readonly sessions = new Map<string, OpenCodeSessionRuntime>();

  getOrCreate(sessionId: string, userId: string): OpenCodeSessionRuntime | null {
    const existing = this.sessions.get(sessionId);
    if (existing) return existing;

    const row = getDb()
      .prepare(
        `SELECT s.id, s.mode, s.model_id, p.root_path
         FROM agent_sessions s JOIN projects p ON p.id = s.project_id
         WHERE s.id = ? AND s.user_id = ? AND s.mode = 'opencode'`,
      )
      .get(sessionId, userId) as { id: string; mode: string; model_id: string | null; root_path: string } | undefined;
    if (!row) return null;

    const safeRoot = assertPathInAllowedRoots(row.root_path);
    const runtime = new OpenCodeSessionRuntime(row.id, safeRoot, row.model_id);
    this.sessions.set(sessionId, runtime);
    return runtime;
  }

  getLiveStatus(sessionId: string): string | null {
    return this.sessions.get(sessionId)?.getStatus() ?? null;
  }

  stopSession(sessionId: string): void {
    const runtime = this.sessions.get(sessionId);
    if (!runtime) return;
    runtime.dispose();
    this.sessions.delete(sessionId);
  }

  stopAll(): void {
    for (const runtime of this.sessions.values()) runtime.dispose();
    this.sessions.clear();
  }
}

export const opencodeManager = new OpenCodeSessionManager();
