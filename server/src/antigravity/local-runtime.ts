import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getDb } from '../db/index.js';
import { generateLocalText, listLocalModels, LocalInferenceError } from '../local/inference.js';
import type { AcpEvent, QueueItemView } from './acp-bridge.js';
import { maybeAutoTitleSession } from './session-title.js';
import { captureTurnCheckpoint } from './session-checkpoints.js';
import { buildRestAiPolicyCompact, isRestScriptsWorkspace } from '../rest-client/ai-policy.js';

const MAX_PROMPT_BYTES = 4200;
const MAX_HISTORY_ROWS = 24;
const MAX_QUEUE = 20;
const TURN_PREFIX = 'Continue the following conversation. Reply only as the assistant.\n\n';
const TURN_SUFFIX = '\n\nAssistant:';
const byteLength = (text: string) => Buffer.byteLength(text, 'utf8');

type HistoryTurn = { role: 'user' | 'assistant'; text: string | null };
type LocalModel = { id: string; name: string };
type Entry = { id: string; text: string; createdAt: number };

// History is newest-first. Keep the latest context without cutting a UTF-8 character
// or dropping any of the current user turn. The inference service adds the chat template.
export function buildLocalPrompt(text: string, newestFirst: readonly HistoryTurn[], policyPrefix?: string): string {
  if (text.includes('\0')) throw new Error('Local chat messages cannot contain null characters.');
  const effectivePrefix = policyPrefix ? `${policyPrefix}\n\n${TURN_PREFIX}` : TURN_PREFIX;
  const current = `User: ${text}${TURN_SUFFIX}`;
  let remaining = MAX_PROMPT_BYTES - byteLength(effectivePrefix) - byteLength(current);
  if (remaining < 0) throw new Error(`Message is too long for local chat (maximum ${MAX_PROMPT_BYTES - byteLength(effectivePrefix + 'User: ' + TURN_SUFFIX)} UTF-8 bytes).`);

  const context: string[] = [];
  for (const row of newestFirst) {
    const prior = row.text?.replaceAll('\0', '').trim();
    if (!prior) continue;
    const label = row.role === 'user' ? 'User: ' : 'Assistant: ';
    const line = `${label}${prior}\n\n`;
    const size = byteLength(line);
    if (size <= remaining) {
      context.push(line);
      remaining -= size;
      continue;
    }
    const ellipsis = '…';
    let budget = remaining - byteLength(label + ellipsis + '\n\n');
    let clipped = '';
    for (const character of prior) {
      budget -= byteLength(character);
      if (budget < 0) break;
      clipped += character;
    }
    if (clipped) context.push(`${label}${clipped}${ellipsis}\n\n`);
    break;
  }
  return effectivePrefix + context.reverse().join('') + current;
}

class LocalRuntime extends EventEmitter {
  readonly mode = 'local';
  private disposed = false;
  private active: { entry: Entry; controller: AbortController } | null = null;
  private queue: Entry[] = [];
  private stream = '';
  private models: LocalModel[] = [];
  private nextModelId: string | null = null;
  private selecting = false;
  private preparing = false;
  private modelRevision = 0;

  constructor(
    readonly sessionId: string,
    private readonly userId: string,
    private modelId: string | null,
    private readonly canAccessProject: () => boolean,
    private readonly projectRoot?: string,
  ) { super(); }

  getStatus() { return this.active || this.queue.length ? 'running' : 'idle'; }

  private queueView(): QueueItemView[] {
    return [
      ...(this.active ? [{ ...this.active.entry, attachmentNames: [], status: 'running' as const }] : []),
      ...this.queue.map(entry => ({ ...entry, attachmentNames: [], status: 'pending' as const })),
    ];
  }

  getSnapshot() {
    if (!this.active && !this.queue.length) return null;
    return { stream: this.stream, thought: '', tools: {}, permissions: [], queue: this.queueView() };
  }

  private event(type: AcpEvent['type'], payload: Record<string, unknown>) {
    if (!this.disposed) this.emit('event', { type, sessionId: this.sessionId, payload } satisfies AcpEvent);
  }

  private isCurrent(): boolean {
    return !this.disposed && this.canAccessProject() && Boolean(getDb()
      .prepare("SELECT 1 FROM agent_sessions WHERE id = ? AND user_id = ? AND mode = 'local'")
      .get(this.sessionId, this.userId));
  }

  private announceModels() { this.event('models', { options: this.models, currentId: this.modelId }); }

  async prepare() {
    if (this.disposed || this.preparing) return;
    this.preparing = true;
    const revision = this.modelRevision;
    try {
      const models = await listLocalModels();
      if (!this.isCurrent() || revision !== this.modelRevision) return;
      this.models = models;
      this.announceModels();
      if (!models.some(model => model.id === this.modelId)) {
        this.event('model_error', { message: 'The selected local model is unavailable. Choose a listed local model.' });
      }
    } catch {
      if (this.isCurrent() && revision === this.modelRevision) {
        this.event('model_error', { message: 'Could not load local models. Check the local inference service.' });
      }
    } finally { this.preparing = false; }
  }

  // HTTP may also select a model. Keep already-attached sockets in sync.
  adoptModel(id: string, models: LocalModel[]) {
    this.modelId = id;
    this.modelRevision += 1;
    this.models = models;
    this.nextModelId = null;
    this.announceModels();
  }

  private persistModel(id: string) {
    getDb().prepare("UPDATE agent_sessions SET local_model_id = ?, updated_at = ? WHERE id = ? AND user_id = ? AND mode = 'local'")
      .run(id, Date.now(), this.sessionId, this.userId);
  }

  async setModel(id: string) {
    if (this.disposed) return;
    if (this.active || this.selecting || this.queue.length) {
      this.event('model_error', { message: 'Choose a local model between turns.' });
      return;
    }
    this.selecting = true;
    const revision = this.modelRevision;
    try {
      const models = await listLocalModels();
      if (!this.isCurrent() || revision !== this.modelRevision) return;
      if (!models.some(model => model.id === id)) {
        this.event('model_error', { message: 'Choose a listed local model.' });
        return;
      }
      this.persistModel(id);
      this.adoptModel(id, models);
    } catch {
      if (this.isCurrent()) this.event('model_error', { message: 'Could not select a local model. Check the local inference service.' });
    } finally {
      this.selecting = false;
      void this.drain();
    }
  }

  queueModelSelection(id: string) {
    if (!this.active) { void this.setModel(id); return; }
    if (!this.models.some(model => model.id === id)) {
      this.event('model_error', { message: 'Choose a listed local model.' });
      return;
    }
    this.nextModelId = id;
  }

  rejectPrompt(message: string) {
    this.event('error', { message });
    if (this.getStatus() === 'running') this.event('status', { status: 'running', mode: this.mode });
  }

  private validatedText(text: string): string | null {
    const trimmed = text.trim();
    if (!trimmed) {
      this.rejectPrompt('Enter a message for local chat.');
      return null;
    }
    try { buildLocalPrompt(trimmed, []); }
    catch (err) {
      this.rejectPrompt((err as Error).message);
      return null;
    }
    return trimmed;
  }

  sendPrompt(text: string) {
    const trimmed = this.validatedText(text);
    if (!trimmed) return;
    if (this.queue.length >= MAX_QUEUE) {
      this.rejectPrompt(`Queue limit reached (${MAX_QUEUE} messages).`);
      return;
    }
    const fromQueue = this.queue.length > 0;
    this.queue.push({ id: crypto.randomUUID(), text: trimmed, createdAt: Date.now() });
    if (this.active || this.selecting) this.event('queue_update', { items: this.queueView() });
    else void this.drain(fromQueue);
  }

  editQueuedPrompt(id: string, text: string) {
    const item = this.queue.find(entry => entry.id === id);
    if (!item) return;
    const trimmed = this.validatedText(text);
    if (!trimmed) return;
    item.text = trimmed;
    this.event('queue_update', { items: this.queueView() });
  }

  deleteQueuedPrompt(id: string) {
    const index = this.queue.findIndex(entry => entry.id === id);
    if (index === -1) return;
    this.queue.splice(index, 1);
    this.event('queue_update', { items: this.queueView() });
  }

  runQueuedPromptNow(id: string) {
    if (this.disposed) return;
    const idx = this.queue.findIndex(entry => entry.id === id);
    if (idx === -1) return;
    const [item] = this.queue.splice(idx, 1);
    this.queue.unshift(item);
    this.event('queue_update', { items: this.queueView() });
    if (this.active) {
      this.cancel();
    } else if (!this.selecting) {
      void this.drain(true);
    }
  }

  cancel() { this.active?.controller.abort(); }

  private persistMessage(role: 'user' | 'assistant', text: string): string {
    const id = crypto.randomUUID();
    getDb().prepare('INSERT INTO agent_messages (id, agent_session_id, role, content_json, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, this.sessionId, role, JSON.stringify({ text }), Date.now());
    return id;
  }

  private updateStatus(status: 'running' | 'idle') {
    getDb().prepare("UPDATE agent_sessions SET status = ?, updated_at = ? WHERE id = ? AND user_id = ? AND mode = 'local'")
      .run(status, Date.now(), this.sessionId, this.userId);
  }

  private async drain(fromQueue = true): Promise<void> {
    if (this.disposed || this.active || this.selecting) return;
    if (!this.isCurrent()) { localManager.stopSession(this.sessionId); return; }
    if (this.nextModelId) {
      this.persistModel(this.nextModelId);
      this.adoptModel(this.nextModelId, this.models);
    }
    const entry = this.queue.shift();
    if (!entry) { localManager.release(this.sessionId, this); return; }

    const controller = new AbortController();
    this.active = { entry, controller };
    this.stream = '';
    let message: string | undefined;
    try {
      this.updateStatus('running');
      this.event('status', { status: 'running', mode: this.mode, fromQueue });
      this.event('queue_update', { items: this.queueView() });

      const sessionMeta = getDb()
        .prepare('SELECT compacted_summary, compacted_at FROM agent_sessions WHERE id = ?')
        .get(this.sessionId) as { compacted_summary: string | null; compacted_at: number | null } | undefined;
      const since = sessionMeta?.compacted_at ?? 0;

      const history = getDb().prepare(`
        SELECT role,
               CASE WHEN json_valid(content_json) THEN
                 CASE WHEN json_type(content_json, '$.text') = 'text'
                   THEN substr(json_extract(content_json, '$.text'), 1, ?) END
               END AS text
        FROM agent_messages
        WHERE agent_session_id = ? AND role IN ('user', 'assistant') AND created_at > ?
        ORDER BY created_at DESC, rowid DESC LIMIT ?
      `).all(MAX_PROMPT_BYTES, this.sessionId, since, MAX_HISTORY_ROWS) as HistoryTurn[];
      const restPolicy = this.projectRoot && isRestScriptsWorkspace(this.projectRoot)
        ? buildRestAiPolicyCompact(this.projectRoot)
        : '';
      const compactedPrefix = sessionMeta?.compacted_summary?.trim()
        ? `[Compacted Context Summary]\n${sessionMeta.compacted_summary.trim()}`
        : '';
      const policyPrefix = [restPolicy, compactedPrefix].filter(Boolean).join('\n\n') || undefined;
      const prompt = buildLocalPrompt(entry.text, history, policyPrefix);
      const title = maybeAutoTitleSession(this.sessionId, entry.text);
      if (title) this.event('session_title', { title });
      const userMsgId = this.persistMessage('user', entry.text);
      try {
        captureTurnCheckpoint({
          sessionId: this.sessionId,
          projectRoot: this.projectRoot,
          messageId: userMsgId,
          userPrompt: entry.text,
        });
      } catch {
        // non-fatal
      }

      if (!this.modelId) {
        message = 'Choose a local model before sending a message.';
        return;
      }
      const output = await generateLocalText(this.modelId, prompt, { maxTokens: 512, signal: controller.signal });
      if (controller.signal.aborted || !this.isCurrent()) return;
      if (!output.trim()) { message = 'The local model returned an empty response.'; return; }
      this.persistMessage('assistant', output);
      this.stream = output;
      this.event('message_chunk', { text: output });
    } catch (err) {
      message = err instanceof LocalInferenceError && err.statusCode === 404
        ? 'The selected local model is unavailable. Choose a listed local model.'
        : 'Local generation failed. Check the local inference service or try again.';
    } finally {
      this.active = null;
      this.stream = '';
      if (!this.disposed) {
        // Clear persisted running state even when project access was revoked during inference.
        this.updateStatus('idle');
        if (this.isCurrent()) {
          if (controller.signal.aborted) this.event('turn_complete', { cancelled: true });
          else if (message) this.event('error', { message });
          else this.event('turn_complete', {});
          this.event('status', { status: 'idle', mode: this.mode });
          this.event('queue_update', { items: this.queueView() });
          // Yield before a queued turn so the client can render the completed turn.
          if (this.queue.length || this.nextModelId) setImmediate(() => void this.drain());
          else localManager.release(this.sessionId, this);
        } else localManager.stopSession(this.sessionId);
      }
    }
  }

  canRelease() { return !this.active && !this.selecting && !this.queue.length && !this.nextModelId && this.listenerCount('event') === 0; }

  stop() {
    this.disposed = true;
    this.queue = [];
    this.nextModelId = null;
    this.cancel();
    if (this.active) this.updateStatus('idle');
    this.emit('dispose');
    this.removeAllListeners();
  }
}

const runtimes = new Map<string, LocalRuntime>();
export const localManager = {
  getOrCreate(sessionId: string, userId: string, modelId: string | null, canAccessProject: () => boolean, projectRoot?: string) {
    let runtime = runtimes.get(sessionId);
    if (!runtime) {
      runtime = new LocalRuntime(sessionId, userId, modelId, canAccessProject, projectRoot);
      runtimes.set(sessionId, runtime);
    }
    return runtime;
  },
  getLiveStatus(sessionId: string) { return runtimes.get(sessionId)?.getStatus() ?? null; },
  adoptModel(sessionId: string, id: string, models: LocalModel[]) { runtimes.get(sessionId)?.adoptModel(id, models); },
  release(sessionId: string, runtime: LocalRuntime) {
    if (runtimes.get(sessionId) === runtime && runtime.canRelease()) this.stopSession(sessionId);
  },
  stopSession(sessionId: string) {
    const runtime = runtimes.get(sessionId);
    runtimes.delete(sessionId);
    runtime?.stop();
  },
  stopAll() { for (const sessionId of runtimes.keys()) this.stopSession(sessionId); },
};
