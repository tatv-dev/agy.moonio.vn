import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';
import { config } from '../config.js';
import type { DelegationTurn } from '../orchestration/turn.js';
import { createDelegationMcp } from '../orchestration/mcp.js';
import { applyRunAsEnv, wrapCliCommand } from '../system/cli-identity.js';
import { getDb, recordSessionUsage } from '../db/index.js';
import { assertPathInAllowedRoots } from '../projects/fs-safe.js';
import { redactToolOutput, redactToolPayload } from '../security/toolcall-redaction.js';
import { parseModels, type ModelState } from './acp-models.js';
import { maybeAutoTitleSession, updateSessionTitle } from './session-title.js';
import { clearSessionHandoff, consumeSessionHandoff, markSessionHandoff } from './session-handoff.js';
import { captureTurnCheckpoint } from './session-checkpoints.js';
import { getAgyProfileEnv, getProjectAgyProfileId } from './agy-profiles.js';
import { isRestScriptsWorkspace, wrapRestAiPrompt } from '../rest-client/ai-policy.js';

export type AgentMode = 'acp' | 'headless';
export type ExecutionMode = 'plan' | 'review' | 'turbo';
export interface PromptAttachment {
  name: string;
  mimeType: string;
  kind: 'image' | 'audio' | 'text' | 'file';
  data: string;
  size: number;
}

export interface QueuedPrompt {
  delegation?: DelegationTurn;
  id: string;
  text: string;
  attachments: PromptAttachment[];
  createdAt: number;
}

export interface QueueItemView {
  id: string;
  text: string;
  attachmentNames: string[];
  status: 'running' | 'pending';
  createdAt: number;
}

export interface AcpEvent {
  type:
    | 'status'
    | 'models'
    | 'model_error'
    | 'execution_mode'
    | 'session_title'
    | 'message_chunk'
    | 'thought_chunk'
    | 'tool_call'
    | 'tool_call_update'
    | 'permission_request'
    | 'subagents'
    | 'turn_snapshot'
    | 'queue_update'
    | 'turn_complete'
    | 'error'
    | 'stderr';
  sessionId: string;
  payload: Record<string, unknown>;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

const cachedAgyModelsByProfile = new Map<string, ModelState>();

class AcpSessionRuntime extends EventEmitter {
  readonly sessionId: string;
  readonly projectRoot: string;
  readonly mode: AgentMode;
  readonly profileId: string;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private acpSessionId: string | null = null;
  private rpcSeq = 1;
  private pending = new Map<number, PendingRpc>();
  private initialized = false;
  private delegationMcp?: Awaited<ReturnType<typeof createDelegationMcp>>;
  private mcpDisabled = false;
  get delegation() { return this.activePrompt?.delegation; }
  private loadingSession = false;
  private starting: Promise<void> | null = null;
  private turnActive = false;
  private selectionChanging = false;
  private executionMode: ExecutionMode = 'review';
  private models: ModelState = { options: [], currentId: null };
  private disposed = false;
  private status: 'idle' | 'running' | 'stopped' = 'idle';
  private activeAssistantText = '';
  private activeThoughtText = '';
  private activeTools = new Map<string, Record<string, unknown>>();
  private activeToolMsgIds = new Map<string, string>();
  private pendingPermissions = new Map<number | string, Record<string, unknown>>();
  private activePrompt: QueuedPrompt | null = null;
  private queue: QueuedPrompt[] = [];
  private queuedSelection: { modelId?: string; reasoningId?: string } | null = null;

  constructor(sessionId: string, projectRoot: string, mode: AgentMode, profileId: string) {
    super();
    this.sessionId = sessionId;
    this.projectRoot = projectRoot;
    this.mode = mode;
    this.profileId = profileId;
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

  private emitQueueUpdate(): void {
    this.emitEvent('queue_update', { items: this.getQueueView() });
  }

  getSnapshot(): {
    stream: string;
    thought: string;
    tools: Record<string, Record<string, unknown>>;
    permissions: Array<Record<string, unknown>>;
    executionMode: ExecutionMode;
    queue: QueueItemView[];
  } | null {
    if (this.status !== 'running' && this.pendingPermissions.size === 0 && !this.activePrompt && this.queue.length === 0) {
      return null;
    }
    return {
      stream: this.activeAssistantText,
      thought: this.activeThoughtText,
      tools: Object.fromEntries(this.activeTools.entries()),
      permissions: [...this.pendingPermissions.values()],
      executionMode: this.executionMode,
      queue: this.getQueueView(),
    };
  }

  private clearActiveTurn(): void {
    this.activeAssistantText = '';
    this.activeThoughtText = '';
    this.activeTools.clear();
    this.activeToolMsgIds.clear();
    this.pendingPermissions.clear();
  }

  private updateDbStatus(status: 'idle' | 'running' | 'stopped', acpSessionId?: string | null): void {
    this.status = status;
    if (!this.sessionId) return; // Catalog probes have no persisted conversation.
    const db = getDb();
    if (acpSessionId !== undefined) {
      db.prepare('UPDATE agent_sessions SET status = ?, acp_session_id = ?, updated_at = ? WHERE id = ?').run(
        status,
        acpSessionId,
        Date.now(),
        this.sessionId,
      );
    } else {
      db.prepare('UPDATE agent_sessions SET status = ?, updated_at = ? WHERE id = ?').run(
        status,
        Date.now(),
        this.sessionId,
      );
    }
    this.emitEvent('status', { status, mode: this.mode });
  }

  private persistMessage(role: 'user' | 'assistant' | 'tool' | 'system', content: Record<string, unknown>): string {
    const id = crypto.randomUUID();
    const db = getDb();
    db.prepare(
      'INSERT INTO agent_messages (id, agent_session_id, role, content_json, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(id, this.sessionId, role, JSON.stringify(content), Date.now());
    return id;
  }

  private updatePersistedMessage(messageId: string, content: Record<string, unknown>): void {
    const db = getDb();
    db.prepare('UPDATE agent_messages SET content_json = ? WHERE id = ? AND agent_session_id = ?').run(
      JSON.stringify(content),
      messageId,
      this.sessionId,
    );
  }

  private mergeToolPayload(
    prev: Record<string, unknown> | undefined,
    next: Record<string, unknown>,
    toolId: string,
  ): Record<string, unknown> {
    const merged: Record<string, unknown> = { ...(prev ?? {}), ...next, type: 'tool_call', toolCallId: next.toolCallId ?? toolId };
    if (prev) {
      for (const key of ['title', 'kind', 'rawInput', 'locations'] as const) {
        const val = next[key];
        const empty = val === undefined || val === null || val === '' || (Array.isArray(val) && val.length === 0);
        if (empty && prev[key] !== undefined) merged[key] = prev[key];
      }
      if ((!Array.isArray(next.content) || next.content.length === 0) && Array.isArray(prev.content) && prev.content.length > 0) {
        merged.content = prev.content;
      }
    }
    return merged;
  }

  private emitEvent(type: AcpEvent['type'], payload: Record<string, unknown>): void {
    this.emit('event', { type, sessionId: this.sessionId, payload } satisfies AcpEvent);
  }

  private sendRpcRequest(method: string, params: Record<string, unknown>, onResult?: (value: unknown) => void): Promise<unknown> {
    if (!this.proc || this.proc.killed) {
      return Promise.reject(new Error('ACP process is not running'));
    }
    const id = this.rpcSeq++;
    const msg = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    const proc = this.proc;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Antigravity did not respond to ${method}.`));
      }, method === 'session/prompt' ? 30 * 60_000 : 20_000);
      timer.unref();
      const fail = (err: Error) => { clearTimeout(timer); reject(err); };
      this.pending.set(id, {
        resolve: value => {
          clearTimeout(timer);
          try {
            // Apply state-bearing replies in wire order relative to notifications.
            onResult?.(value);
            resolve(value);
          } catch (err) { reject(err); }
        },
        reject: fail,
      });
      proc.stdin.write(msg, 'utf8', err => {
        if (err && this.pending.delete(id)) fail(err);
      });
    });
  }

  private sendRpcNotification(method: string, params: Record<string, unknown>): void {
    if (!this.proc || this.proc.killed) return;
    const msg = JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n';
    this.proc.stdin.write(msg, 'utf8');
  }

  sendPermissionResponse(rpcId: number | string, optionId: string | null): void {
    this.pendingPermissions.delete(rpcId);
    if (!this.proc || this.proc.killed) return;
    const result = optionId
      ? { outcome: { outcome: 'selected', optionId } }
      : { outcome: { outcome: 'cancelled' } };
    const msg = JSON.stringify({ jsonrpc: '2.0', id: rpcId, result }) + '\n';
    this.proc.stdin.write(msg, 'utf8');
  }

  private recordActiveModel(): void {
    const id = this.models.currentId;
    if (!id) return;
    const label = this.models.options.find((o) => o.id === id)?.name || id;
    recordSessionUsage(this.sessionId, { modelId: label });
  }

  private extractAndRecordUsage(payload: unknown): void {
    if (!payload || typeof payload !== 'object') return;
    const obj = payload as Record<string, unknown>;
    const src = (obj.usage && typeof obj.usage === 'object' ? obj.usage : obj) as Record<string, unknown>;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
    const addInputTokens = num(src.inputTokens) || num(src.input_tokens) || num(src.promptTokens) || num(src.prompt_tokens);
    const addOutputTokens = num(src.outputTokens) || num(src.output_tokens) || num(src.completionTokens) || num(src.completion_tokens);
    if (addInputTokens > 0 || addOutputTokens > 0) {
      recordSessionUsage(this.sessionId, { addInputTokens, addOutputTokens });
    }
  }

  private emitModels() {
    const { options, currentId, reasoning } = this.models;
    if (options.length > 0) {
      cachedAgyModelsByProfile.set(this.profileId, this.models);
    }
    this.recordActiveModel();
    this.emitEvent('models', {
      options,
      currentId,
      ...(reasoning ? { reasoning: { options: reasoning.options, currentId: reasoning.currentId } } : {}),
    });
  }

  async prepare(): Promise<void> {
    try {
      if (this.mode === 'acp') await this.ensureAcpStarted();
      this.emitModels();
    } catch (err) {
      this.emitEvent('model_error', { message: err instanceof Error ? err.message : 'Could not load models.' });
    }
  }

  async setModel(modelId: string): Promise<void> {
    await this.changeSelection('model', modelId);
  }

  async setReasoning(id: string): Promise<void> {
    await this.changeSelection('reasoning level', id);
  }

  setExecutionMode(mode: ExecutionMode): void {
    this.executionMode = mode;
    this.emitEvent('execution_mode', { mode });
    if (this.acpSessionId && this.mode === 'acp') {
      void this.sendRpcRequest('session/set_mode', {
        sessionId: this.acpSessionId,
        modeId: mode === 'plan' ? 'plan' : 'code',
      }).catch(() => {});
    }
  }

  private async changeSelection(kind: 'model' | 'reasoning level', id: string): Promise<void> {
    if (this.turnActive || this.selectionChanging) {
      this.emitEvent('model_error', { message: `Wait for the current agent action before changing the ${kind}.` });
      return;
    }
    this.selectionChanging = true;
    try {
      if (this.mode !== 'acp') throw new Error(kind === 'model'
        ? 'Headless mode uses the CLI default model.'
        : 'Headless mode does not expose reasoning levels.');
      await this.ensureAcpStarted();
      this.recordActiveModel();
      const selection = kind === 'model' ? this.models : this.models.reasoning;
      if (!selection) throw new Error('This session does not expose reasoning levels.');
      if (!selection.options.some(choice => choice.id === id)) throw new Error(`This ${kind} is not available for the current session.`);
      const sessionId = this.acpSessionId;
      if (selection.configId) {
        await this.sendRpcRequest('session/set_config_option', { sessionId, configId: selection.configId, value: id }, result => {
          if (!this.applyConfigOptions(result)) throw new Error('Antigravity did not return updated session options.');
        });
      } else {
        await this.sendRpcRequest('session/set_model', { sessionId, modelId: id }, () => {
          if (this.models.configId) return;
          this.models = { ...this.models, currentId: id };
          this.emitModels();
        });
      }
    } catch (err) {
      this.emitEvent('model_error', { message: err instanceof Error ? err.message : `Could not change ${kind}.` });
    } finally { this.selectionChanging = false; }
  }

  private applyConfigOptions(payload: unknown): boolean {
    if (!Array.isArray((payload as { configOptions?: unknown } | null)?.configOptions)) return false;
    this.models = parseModels(payload, this.models);
    this.emitModels();
    return true;
  }

  static async discoverModels(root: string, profileId: string): Promise<ModelState | null> {
    const probe = new AcpSessionRuntime('', root, 'acp', profileId);
    try {
      await probe.ensureAcpStarted();
      return probe.models.options.length ? probe.models : null;
    } finally { probe.stop(); }
  }

  private async ensureAcpStarted(): Promise<void> {
    if (this.disposed) throw new Error('Conversation was closed.');
    if (this.starting) return this.starting;
    if (this.proc && !this.proc.killed && this.initialized && this.acpSessionId) return;
    const wasMcpDisabled = this.mcpDisabled;
    this.starting = this.startAcp().catch(async err => {
      if (this.proc && !this.proc.killed) this.proc.kill();
      this.initialized = false;
      this.acpSessionId = null;
      // If the ACP process itself died while trying to attach delegation MCP, retry once cleanly without MCP.
      if (!wasMcpDisabled && this.mcpDisabled && !this.disposed) {
        try {
          await this.startAcp(false);
          return;
        } catch (retryErr) {
          if (this.proc && !this.proc.killed) this.proc.kill();
          this.initialized = false;
          this.acpSessionId = null;
          throw retryErr;
        }
      }
      throw err;
    }).finally(() => { this.starting = null; });
    return this.starting;
  }

  private async startAcp(allowMcp = !this.mcpDisabled): Promise<void> {
    const validRoot = assertPathInAllowedRoots(this.projectRoot);
    const acpCmd = wrapCliCommand('agy', config.agyBin, ['acp', '--add-dir', validRoot]);
    const baseEnv = applyRunAsEnv(getAgyProfileEnv(this.profileId), 'agy');
    const existingNoProxy = baseEnv.NO_PROXY ?? baseEnv.no_proxy ?? '';
    const noProxyList = [...new Set([...existingNoProxy.split(',').map(s => s.trim()).filter(Boolean), '127.0.0.1', 'localhost'])].join(',');
    const proc = spawn(acpCmd.bin, acpCmd.args, {
      cwd: validRoot,
      env: { ...baseEnv, NO_PROXY: noProxyList, no_proxy: noProxyList },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc = proc;

    const close = (err: Error) => {
      if (this.proc !== proc) return;
      this.delegation?.stop();
      this.delegationMcp?.close();
      this.delegationMcp = undefined;
      for (const pending of this.pending.values()) pending.reject(err);
      this.pending.clear();
      this.initialized = false;
      this.acpSessionId = null;
      this.models = { options: [], currentId: null };
      this.proc = null;
      if (!this.disposed) this.updateDbStatus('stopped');
    };
    proc.on('error', err => close(new Error(`Could not start AGY CLI: ${err.message}. Check AGY_BIN and the service user.`)));
    proc.stdin.on('error', () => { /* write callback rejects the request */ });
    proc.on('close', code => close(new Error(`AGY CLI exited (${code ?? 'terminated'}). Check the service logs and AGY login.`)));

    // Never relay an echoed session credential through stderr, RPC errors, or persisted tool events.
    let secret: string | undefined;
    const redact = (line: string) => secret ? line.replaceAll(secret, '[redacted]') : line;
    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => {
      const trimmed = redact(line.trim());
      if (!trimmed || this.proc !== proc) return;
      try {
        const msg = JSON.parse(trimmed) as {
          id?: number | string;
          method?: string;
          params?: Record<string, unknown>;
          result?: unknown;
          error?: { message?: string };
        };
        this.handleRpcMessage(msg);
      } catch {
        // Ignore non-JSON stdout noise
      }
    });

    const errRl = readline.createInterface({ input: proc.stderr });
    errRl.on('line', (line) => {
      if (line.trim()) {
        this.emitEvent('stderr', { text: redact(line) });
      }
    });

    const initResult = await this.sendRpcRequest('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
      },
    });
    const loadSupported =
      (initResult as { agentCapabilities?: { loadSession?: boolean } } | undefined)?.agentCapabilities?.loadSession !== false;

    // Session-scoped tools are inert until an explicitly enabled Auto turn. Never share a fork's token.
    const supportsHttp = (initResult as { agentCapabilities?: { mcpCapabilities?: { http?: boolean } } })?.agentCapabilities?.mcpCapabilities?.http;
    if (allowMcp && supportsHttp && this.sessionId && !isRestScriptsWorkspace(validRoot)) {
      const mcp = await createDelegationMcp(async (name, args) => {
        if (!this.delegation || this.disposed || this.proc !== proc) throw new Error('No active delegated turn.');
        return this.delegation.call(name, args);
      }).catch(() => undefined);
      if (this.disposed || this.proc !== proc) { mcp?.close(); throw new Error('Session closed.'); }
      this.delegationMcp = mcp;
      secret = mcp?.config.headers[0].value.slice('Bearer '.length);
    }
    const openSession = async (method: 'session/load' | 'session/new', params: Record<string, unknown>, onResult: (value: unknown) => void) => {
      const mcp = this.delegationMcp;
      try {
        await this.sendRpcRequest(method, { ...params, mcpServers: mcp ? [mcp.config] : [] }, onResult);
      } catch (err) {
        const msg = err instanceof Error ? redact(err.message) : String(err);
        // Never let session-scoped MCP break a normal ACP or native Orchestrator session.
        if (!mcp || this.disposed) throw err;
        if (method === 'session/load' && /session not found/i.test(msg)) throw err;
        console.warn(`[ACP] ${method} with delegation MCP failed (${msg}); retrying without MCP.`);
        this.mcpDisabled = true;
        mcp.close();
        this.delegationMcp = undefined;
        if (this.proc !== proc) throw err;
        await this.sendRpcRequest(method, { ...params, mcpServers: [] }, onResult);
      }
    };
    let loaded = false;
    if (this.sessionId && loadSupported) {
      const db = getDb();
      const row = db
        .prepare('SELECT acp_session_id FROM agent_sessions WHERE id = ?')
        .get(this.sessionId) as { acp_session_id: string | null } | undefined;
      const savedAcpSessionId = row?.acp_session_id;
      if (savedAcpSessionId) {
        this.loadingSession = true;
        try {
          await openSession(
            'session/load',
            { sessionId: savedAcpSessionId, cwd: validRoot },
            (value) => {
              if (this.disposed || this.proc !== proc) throw new Error('AGY CLI session was closed.');
              this.acpSessionId = savedAcpSessionId;
              this.initialized = true;
              const nextModels = parseModels(value, this.models);
              if (nextModels.options.length > 0 || nextModels.reasoning) {
                this.models = nextModels;
              }
              loaded = true;
            },
          );
          clearSessionHandoff(this.sessionId);
        } catch {
          loaded = false;
          const hasPrior = Boolean(
            db
              .prepare("SELECT 1 FROM agent_messages WHERE agent_session_id = ? AND role IN ('user', 'assistant') LIMIT 1")
              .get(this.sessionId),
          );
          if (hasPrior) markSessionHandoff(this.sessionId);
        } finally {
          this.loadingSession = false;
        }
      }
    }

    if (!loaded) {
      await openSession('session/new', { cwd: validRoot }, value => {
        const sessionRes = value as { sessionId?: string } | undefined;
        if (!sessionRes?.sessionId || this.disposed || this.proc !== proc) throw new Error('AGY CLI did not open an ACP session.');
        this.acpSessionId = sessionRes.sessionId;
        this.initialized = true;
        this.models = parseModels(sessionRes);
      });
    }
    this.updateDbStatus(this.turnActive ? 'running' : 'idle', this.acpSessionId);
    this.emitModels();
  }

  async forkAcpSession(): Promise<string | null> {
    if (this.mode !== 'acp' || this.disposed) return null;
    try {
      await this.ensureAcpStarted();
      this.recordActiveModel();
      if (!this.acpSessionId) return null;
      const validRoot = assertPathInAllowedRoots(this.projectRoot);
      const res = await this.sendRpcRequest('session/fork', {
        sessionId: this.acpSessionId,
        cwd: validRoot,
        mcpServers: [],
      });
      const forkedId = (res as { sessionId?: unknown } | undefined)?.sessionId;
      return typeof forkedId === 'string' && forkedId.length > 0 ? forkedId : null;
    } catch {
      return null;
    }
  }

  private handleRpcMessage(msg: {
    id?: number | string;
    method?: string;
    params?: Record<string, unknown>;
    result?: unknown;
    error?: { message?: string };
  }): void {
    // Response to our outgoing request
    if (msg.id !== undefined && !msg.method) {
      const numericId = Number(msg.id);
      const pending = this.pending.get(numericId);
      if (pending) {
        this.pending.delete(numericId);
        if (msg.error) {
          pending.reject(new Error(msg.error.message || 'ACP RPC error'));
        } else {
          pending.resolve(msg.result);
        }
      }
      return;
    }

    // Incoming notification from agent
    if (msg.method === 'session/update' && msg.params) {
      const update = (msg.params.update ?? msg.params) as Record<string, unknown>;
      const kind = String(update.sessionUpdate ?? update.type ?? '');
      const content = update.content as { text?: string } | undefined;

      if (kind === 'config_option_update') {
        if (msg.params.sessionId === undefined || msg.params.sessionId === this.acpSessionId) {
          this.applyConfigOptions(update);
        }
      } else if (kind === 'usage_update' || update.usage) {
        this.extractAndRecordUsage(update);
      } else if (kind === 'session_info_update' && typeof update.title === 'string') {
        const nextTitle = updateSessionTitle(this.sessionId, update.title);
        if (nextTitle) this.emitEvent('session_title', { title: nextTitle });
      } else if (this.loadingSession) {
        // Skip replayed history chunks during session/load; SQLite already holds persisted messages.
        return;
      } else if (kind === 'agent_message_chunk' || kind === 'agent_message') {
        const text = String(content?.text ?? update.text ?? '');
        if (text) {
          this.activeAssistantText += text;
          this.emitEvent('message_chunk', { text });
        }
      } else if (kind === 'agent_thought_chunk' || kind === 'agent_thought') {
        const text = String(content?.text ?? update.text ?? '');
        if (text) {
          this.activeThoughtText += text;
          this.emitEvent('thought_chunk', { text });
        }
      } else if (kind === 'tool_call' || kind === 'tool_call_update') {
        const toolId = String(update.toolCallId ?? update.id ?? `tool-${Date.now()}-${this.activeTools.size}`);
        const merged = redactToolPayload(this.mergeToolPayload(this.activeTools.get(toolId), update, toolId), 'AGY (ACP)');
        this.activeTools.set(toolId, merged);
        this.emitEvent(kind === 'tool_call' ? 'tool_call' : 'tool_call_update', merged);
        const existingMsgId = this.activeToolMsgIds.get(toolId);
        if (existingMsgId) {
          this.updatePersistedMessage(existingMsgId, merged);
        } else {
          const msgId = this.persistMessage('tool', merged);
          this.activeToolMsgIds.set(toolId, msgId);
        }
      }
      return;
    }

    // Reverse request from agent asking user permission
    if (msg.method === 'session/request_permission' && msg.id !== undefined) {
      if (this.executionMode === 'turbo') {
        const options = Array.isArray(msg.params?.options)
          ? (msg.params.options as Array<{ optionId?: unknown; kind?: unknown }>)
          : [];
        const chosen =
          options.find((opt) => opt.kind === 'allow_always' && typeof opt.optionId === 'string') ??
          options.find((opt) => opt.kind === 'allow_once' && typeof opt.optionId === 'string') ??
          options.find((opt) => typeof opt.kind === 'string' && opt.kind.startsWith('allow') && typeof opt.optionId === 'string') ??
          options.find((opt) => typeof opt.optionId === 'string');
        if (chosen && typeof chosen.optionId === 'string') {
          this.sendPermissionResponse(msg.id, chosen.optionId);
          return;
        }
      }
      const permissionPayload = {
        rpcId: msg.id,
        ...(msg.params ?? {}),
      };
      this.pendingPermissions.set(msg.id, permissionPayload);
      this.emitEvent('permission_request', permissionPayload);
    }
  }

  async sendPrompt(text: string, attachments: PromptAttachment[] = [], delegation?: DelegationTurn): Promise<void> {
    const trimmed = text.trim();
    if ((!trimmed && attachments.length === 0) || this.disposed) return;
    if (this.selectionChanging) {
      this.emitEvent('error', { message: 'Wait for the current action before sending another message.' });
      return;
    }
    if (this.turnActive) {
      if (this.queue.length >= 20) {
        this.emitEvent('error', { message: 'Queue limit reached (20 messages).' });
        return;
      }
      this.queue.push({ id: crypto.randomUUID(), text: trimmed, attachments, delegation, createdAt: Date.now() });
      this.emitQueueUpdate();
      return;
    }
    await this.executePrompt({ id: crypto.randomUUID(), text: trimmed, attachments, delegation, createdAt: Date.now() }, false);
  }

  editQueuedPrompt(id: string, newText: string): void {
    const trimmed = newText.trim();
    if (this.disposed) return;
    const pending = this.queue.find((item) => item.id === id);
    if (pending) {
      if (!trimmed && pending.attachments.length === 0) return;
      pending.text = trimmed;
      pending.delegation = undefined; // Consent was for the original message.
      this.emitQueueUpdate();
      return;
    }
    if (this.activePrompt && this.activePrompt.id === id) {
      if (!trimmed && this.activePrompt.attachments.length === 0) return;
      this.queue.unshift({
        id: crypto.randomUUID(),
        text: trimmed,
        attachments: this.activePrompt.attachments,
        createdAt: Date.now(),
      });
      this.emitQueueUpdate();
      this.cancel();
    }
  }

  deleteQueuedPrompt(id: string): void {
    if (this.disposed) return;
    const idx = this.queue.findIndex((item) => item.id === id);
    if (idx !== -1) {
      this.queue.splice(idx, 1);
      this.emitQueueUpdate();
      return;
    }
    if (this.activePrompt && this.activePrompt.id === id) {
      this.cancel();
    }
  }

  runQueuedPromptNow(id: string): void {
    if (this.disposed) return;
    const idx = this.queue.findIndex((item) => item.id === id);
    if (idx === -1) return;
    const [item] = this.queue.splice(idx, 1);
    this.queue.unshift(item);
    this.emitQueueUpdate();
    if (this.turnActive) {
      this.cancel();
    } else if (!this.selectionChanging) {
      const next = this.queue.shift();
      if (next) void this.executePrompt(next, true);
    }
  }

  queueModelSelection(modelId?: string, reasoningId?: string): void {
    if (this.disposed) return;
    if (!this.turnActive && !this.selectionChanging) {
      void (async () => {
        if (modelId && modelId !== this.models.currentId) await this.setModel(modelId);
        if (reasoningId && reasoningId !== this.models.reasoning?.currentId) await this.setReasoning(reasoningId);
      })();
      return;
    }
    this.queuedSelection = { modelId, reasoningId };
  }

  private async applyQueuedSelection(): Promise<void> {
    const sel = this.queuedSelection;
    this.queuedSelection = null;
    if (!sel || this.disposed) return;
    if (sel.modelId && sel.modelId !== this.models.currentId) {
      await this.setModel(sel.modelId);
    }
    if (sel.reasoningId && sel.reasoningId !== this.models.reasoning?.currentId) {
      await this.setReasoning(sel.reasoningId);
    }
  }

  private async executePrompt(entry: QueuedPrompt, fromQueue: boolean): Promise<void> {
    this.turnActive = true;
    this.activePrompt = entry;
    this.emitQueueUpdate();
    try {
      await this.runPrompt(entry.text, entry.attachments, fromQueue);
    } catch (err) {
      if (!this.disposed) {
        this.updateDbStatus('idle');
        this.emitEvent('error', { message: err instanceof Error ? err.message : 'Agent request failed.' });
      }
    } finally {
      entry.delegation?.stop();
      this.turnActive = false;
      if (this.activePrompt) {
        this.activePrompt = null;
        this.emitQueueUpdate();
      }
      if (!this.disposed && (this.queue.length > 0 || this.queuedSelection) && !this.selectionChanging) {
        const next = this.queue.shift();
        setImmediate(() => {
          void (async () => {
            if (this.disposed || this.turnActive) return;
            await this.applyQueuedSelection();
            if (next && !this.disposed && !this.turnActive) {
              void this.executePrompt(next, true);
            }
          })();
        });
      }
    }
  }

  private async runPrompt(trimmed: string, attachments: PromptAttachment[], fromQueue = false): Promise<void> {
    const handoffPrefix = consumeSessionHandoff(this.sessionId);
    const autoTitle = maybeAutoTitleSession(this.sessionId, trimmed, attachments.map((a) => a.name));
    if (autoTitle) this.emitEvent('session_title', { title: autoTitle });
    const userMsgId = this.persistMessage('user', {
      text: trimmed,
      ...(attachments.length
        ? { attachments: attachments.map(({ name, mimeType, kind, size }) => ({ name, mimeType, kind, size })) }
        : {}),
    });
    try {
      captureTurnCheckpoint({
        sessionId: this.sessionId,
        projectRoot: this.projectRoot,
        messageId: userMsgId,
        userPrompt: trimmed,
      });
    } catch {
      // non-fatal
    }
    this.clearActiveTurn();
    if (fromQueue) {
      this.emitEvent('status', { status: 'running', mode: this.mode, fromQueue: true });
    }

    const basePromptText = handoffPrefix ? `${handoffPrefix}${trimmed}` : trimmed;
    const rawPromptText = this.executionMode === 'plan'
      ? `[PLAN MODE - READ ONLY]: Analyze the codebase and produce a clear, actionable implementation plan without modifying files or running mutating commands.\n\n${basePromptText}`
      : basePromptText;
    const promptText = isRestScriptsWorkspace(this.projectRoot)
      ? wrapRestAiPrompt(this.projectRoot, rawPromptText)
      : rawPromptText;

    if (this.mode === 'headless') {
      const headlessText = [
        promptText,
        ...attachments
          .filter((att) => att.kind === 'text')
          .map((att) => `\n\n--- Attached file: ${att.name} ---\n${redactToolOutput(att.data, { filePath: att.name, provider: 'AGY (ACP)' })}`),
        ...attachments
          .filter((att) => att.kind !== 'text')
          .map((att) => `\n\n[Attached ${att.kind}: ${att.name} (${att.mimeType})]`),
      ]
        .filter(Boolean)
        .join('')
        .trim();
      await this.runHeadlessPrompt(headlessText || 'Please inspect the attached files.');
      return;
    }

    this.updateDbStatus('running');
    try {
      await this.ensureAcpStarted();
      this.recordActiveModel();
      const reports = await this.delegation?.prepare(trimmed, Boolean(this.delegationMcp));
      const promptBlocks: Record<string, unknown>[] = [];
      let hasText = false;
      if (promptText) {
        promptBlocks.push({ type: 'text', text: promptText });
        hasText = true;
      }
      if (reports) promptBlocks.push({ type: 'text', text: `\n\n${reports}` });
      for (const att of attachments) {
        if (att.kind === 'image') {
          promptBlocks.push({ type: 'image', mimeType: att.mimeType, data: att.data });
        } else if (att.kind === 'audio') {
          promptBlocks.push({ type: 'audio', mimeType: att.mimeType, data: att.data });
        } else if (att.kind === 'text') {
          promptBlocks.push({ type: 'text', text: `\n\n--- Attached file: ${att.name} ---\n${redactToolOutput(att.data, { filePath: att.name, provider: 'AGY (ACP)' })}` });
          hasText = true;
        } else {
          promptBlocks.push({
            type: 'resource',
            resource: {
              uri: `attachment://${encodeURIComponent(att.name)}`,
              mimeType: att.mimeType,
              blob: att.data,
            },
          });
        }
      }
      if (!hasText) {
        promptBlocks.unshift({ type: 'text', text: 'Please inspect the attached files.' });
      }
      const result = await this.sendRpcRequest('session/prompt', {
        sessionId: this.acpSessionId,
        prompt: promptBlocks,
      });
      this.extractAndRecordUsage(result);
      if (this.activeAssistantText || this.activeThoughtText) {
        this.persistMessage('assistant', {
          text: this.activeAssistantText,
          thought: this.activeThoughtText || undefined,
        });
      }
      this.clearActiveTurn();
      this.activePrompt = null;
      this.emitQueueUpdate();
      this.updateDbStatus('idle');
      this.emitEvent('turn_complete', { result });
    } catch (err) {
      if (this.disposed) return;
      const message = err instanceof Error ? err.message : 'ACP prompt failed';
      this.clearActiveTurn();
      this.persistMessage('system', { error: message });
      this.updateDbStatus('idle');
      this.emitEvent('error', { message });
    }
  }

  private async runHeadlessPrompt(promptText: string): Promise<void> {
    const validRoot = assertPathInAllowedRoots(this.projectRoot);
    const env = applyRunAsEnv(getAgyProfileEnv(this.profileId), 'agy');
    this.updateDbStatus('running');

    const headlessCmd = wrapCliCommand('agy', config.agyBin, ['-p', promptText, '--output-format', 'stream-json']);
    const proc = spawn(
      headlessCmd.bin,
      headlessCmd.args,
      {
        cwd: validRoot,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    this.proc = proc;

    return new Promise((resolve) => {
      proc.on('error', (err) => {
        const message = `Failed to run "${config.agyBin} -p": ${err.message}`;
        this.emitEvent('error', { message });
        this.persistMessage('system', { error: message });
        this.updateDbStatus('idle');
        resolve();
      });

      const rl = readline.createInterface({ input: proc.stdout });
      rl.on('line', (line) => {
        const t = line.trim();
        if (!t) return;
        try {
          const ev = JSON.parse(t) as Record<string, unknown>;
          const text =
            (typeof ev.delta === 'string' && ev.delta) ||
            (typeof ev.text === 'string' && ev.text) ||
            (typeof ev.result === 'string' && ev.result) ||
            '';
          if (text) {
            this.activeAssistantText += text;
            this.emitEvent('message_chunk', { text });
          } else if (ev.type === 'tool_use' || ev.type === 'tool_call') {
            this.emitEvent('tool_call', ev);
          }
        } catch {
          this.activeAssistantText += t + '\n';
          this.emitEvent('message_chunk', { text: t + '\n' });
        }
      });

      const errRl = readline.createInterface({ input: proc.stderr });
      errRl.on('line', (line) => {
        if (line.trim()) this.emitEvent('stderr', { text: line });
      });

      proc.on('close', () => {
        this.proc = null;
        if (this.disposed) { resolve(); return; }
        if (this.activeAssistantText) {
          this.persistMessage('assistant', { text: this.activeAssistantText });
        }
        this.clearActiveTurn();
        this.activePrompt = null;
        this.emitQueueUpdate();
        this.updateDbStatus('idle');
        this.emitEvent('turn_complete', {});
        resolve();
      });
    });
  }

  cancel(): void {
    this.delegation?.stop();
    if (this.mode === 'acp' && this.acpSessionId) {
      this.sendRpcNotification('session/cancel', { sessionId: this.acpSessionId });
    } else if (this.proc && !this.proc.killed) {
      this.proc.kill('SIGTERM');
    }
  }

  stop(): void {
    this.disposed = true;
    this.delegation?.stop();
    this.delegationMcp?.close();
    this.delegationMcp = undefined;
    const proc = this.proc;
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      proc.kill('SIGTERM');
      setTimeout(() => {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
      }, 1500).unref();
    }
    this.updateDbStatus('stopped');
  }
}

class AcpManager {
  private runtimes = new Map<string, AcpSessionRuntime>();

  getOrCreate(sessionId: string, userId: string): AcpSessionRuntime | null {

    const db = getDb();
    const row = db
      .prepare(
        `SELECT s.id, s.mode, s.project_id, p.root_path
         FROM agent_sessions s
         JOIN projects p ON p.id = s.project_id
         WHERE s.id = ? AND s.user_id = ? AND s.mode IN ('acp', 'headless')`,
      )
      .get(sessionId, userId) as { id: string; mode: AgentMode; project_id: string; root_path: string } | undefined;

    if (!row) return null;
    const existing = this.runtimes.get(sessionId);
    if (existing) return existing;
    const profileId = getProjectAgyProfileId(userId, row.project_id);
    const runtime = new AcpSessionRuntime(row.id, row.root_path, row.mode, profileId);
    this.runtimes.set(sessionId, runtime);
    return runtime;
  }

  private catalogRequests = new Map<string, Promise<ModelState | null>>();

  loadModels(profileId: string, root: string) {
    const pending = this.catalogRequests.get(profileId);
    if (pending) return pending;
    const request = AcpSessionRuntime.discoverModels(root, profileId)
      .finally(() => this.catalogRequests.delete(profileId));
    this.catalogRequests.set(profileId, request);
    return request;
  }

  getCachedModels(profileId: string): ModelState | null {
    return cachedAgyModelsByProfile.get(profileId) ?? null;
  }

  getLiveStatus(sessionId: string): string | null {
    return this.runtimes.get(sessionId)?.getStatus() ?? null;
  }

  getActiveProfileId(sessionId: string): string | null {
    return this.runtimes.get(sessionId)?.profileId ?? null;
  }

  stopSession(sessionId: string): void {
    const rt = this.runtimes.get(sessionId);
    if (rt) {
      rt.stop();
      this.runtimes.delete(sessionId);
    }
  }

  stopAll(): void {
    for (const rt of this.runtimes.values()) {
      rt.stop();
    }
    this.runtimes.clear();
  }
}

export const acpManager = new AcpManager();
