import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { assertPathInAllowedRoots } from '../projects/fs-safe.js';

export type AgentMode = 'acp' | 'headless';

export interface AcpEvent {
  type:
    | 'status'
    | 'message_chunk'
    | 'thought_chunk'
    | 'tool_call'
    | 'tool_call_update'
    | 'permission_request'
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

class AcpSessionRuntime extends EventEmitter {
  readonly sessionId: string;
  readonly projectRoot: string;
  readonly mode: AgentMode;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private acpSessionId: string | null = null;
  private rpcSeq = 1;
  private pending = new Map<number, PendingRpc>();
  private initialized = false;
  private status: 'idle' | 'running' | 'stopped' = 'idle';
  private activeAssistantText = '';
  private activeThoughtText = '';

  constructor(sessionId: string, projectRoot: string, mode: AgentMode) {
    super();
    this.sessionId = sessionId;
    this.projectRoot = projectRoot;
    this.mode = mode;
  }

  getStatus(): string {
    return this.status;
  }

  private updateDbStatus(status: 'idle' | 'running' | 'stopped', acpSessionId?: string | null): void {
    this.status = status;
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

  private persistMessage(role: 'user' | 'assistant' | 'tool' | 'system', content: Record<string, unknown>): void {
    const db = getDb();
    db.prepare(
      'INSERT INTO agent_messages (id, agent_session_id, role, content_json, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(crypto.randomUUID(), this.sessionId, role, JSON.stringify(content), Date.now());
  }

  private emitEvent(type: AcpEvent['type'], payload: Record<string, unknown>): void {
    this.emit('event', { type, sessionId: this.sessionId, payload } satisfies AcpEvent);
  }

  private sendRpcRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!this.proc || this.proc.killed) {
      return Promise.reject(new Error('ACP process is not running'));
    }
    const id = this.rpcSeq++;
    const msg = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc!.stdin.write(msg, 'utf8');
    });
  }

  private sendRpcNotification(method: string, params: Record<string, unknown>): void {
    if (!this.proc || this.proc.killed) return;
    const msg = JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n';
    this.proc.stdin.write(msg, 'utf8');
  }

  sendPermissionResponse(rpcId: number | string, optionId: string | null): void {
    if (!this.proc || this.proc.killed) return;
    const result = optionId
      ? { outcome: { outcome: 'selected', optionId } }
      : { outcome: { outcome: 'cancelled' } };
    const msg = JSON.stringify({ jsonrpc: '2.0', id: rpcId, result }) + '\n';
    this.proc.stdin.write(msg, 'utf8');
  }

  private async ensureAcpStarted(): Promise<void> {
    if (this.proc && !this.proc.killed && this.initialized && this.acpSessionId) {
      return;
    }

    const validRoot = assertPathInAllowedRoots(this.projectRoot);
    const proc = spawn(config.agyBin, ['acp', '--add-dir', validRoot], {
      cwd: validRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc = proc;

    proc.on('error', (err) => {
      this.emitEvent('error', {
        message: `Failed to start "${config.agyBin} acp": ${err.message}. Verify agy CLI is installed and on PATH.`,
      });
      this.updateDbStatus('stopped');
    });

    proc.on('exit', (code) => {
      for (const [, pending] of this.pending) {
        pending.reject(new Error(`ACP process exited with code ${code ?? 'null'}`));
      }
      this.pending.clear();
      this.initialized = false;
      this.proc = null;
      this.updateDbStatus('stopped');
    });

    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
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
        this.emitEvent('stderr', { text: line });
      }
    });

    await this.sendRpcRequest('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
      },
    });
    this.initialized = true;

    const sessionRes = (await this.sendRpcRequest('session/new', {
      cwd: validRoot,
      mcpServers: [],
    })) as { sessionId?: string } | undefined;

    this.acpSessionId = sessionRes?.sessionId ?? crypto.randomUUID();
    this.updateDbStatus('idle', this.acpSessionId);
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

      if (kind === 'agent_message_chunk' || kind === 'agent_message') {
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
      } else if (kind === 'tool_call') {
        this.emitEvent('tool_call', update);
        this.persistMessage('tool', { type: 'tool_call', ...update });
      } else if (kind === 'tool_call_update') {
        this.emitEvent('tool_call_update', update);
      }
      return;
    }

    // Reverse request from agent asking user permission
    if (msg.method === 'session/request_permission' && msg.id !== undefined) {
      this.emitEvent('permission_request', {
        rpcId: msg.id,
        ...(msg.params ?? {}),
      });
    }
  }

  async sendPrompt(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;

    this.persistMessage('user', { text: trimmed });
    this.activeAssistantText = '';
    this.activeThoughtText = '';

    if (this.mode === 'headless') {
      await this.runHeadlessPrompt(trimmed);
      return;
    }

    this.updateDbStatus('running');
    try {
      await this.ensureAcpStarted();
      const result = await this.sendRpcRequest('session/prompt', {
        sessionId: this.acpSessionId,
        prompt: [{ type: 'text', text: trimmed }],
      });
      if (this.activeAssistantText || this.activeThoughtText) {
        this.persistMessage('assistant', {
          text: this.activeAssistantText,
          thought: this.activeThoughtText || undefined,
        });
      }
      this.updateDbStatus('idle');
      this.emitEvent('turn_complete', { result });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'ACP prompt failed';
      this.emitEvent('error', { message });
      this.persistMessage('system', { error: message });
      this.updateDbStatus('idle');
    }
  }

  private async runHeadlessPrompt(promptText: string): Promise<void> {
    const validRoot = assertPathInAllowedRoots(this.projectRoot);
    this.updateDbStatus('running');

    const proc = spawn(
      config.agyBin,
      ['-p', promptText, '--output-format', 'stream-json'],
      {
        cwd: validRoot,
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
        if (this.activeAssistantText) {
          this.persistMessage('assistant', { text: this.activeAssistantText });
        }
        this.updateDbStatus('idle');
        this.emitEvent('turn_complete', {});
        resolve();
      });
    });
  }

  cancel(): void {
    if (this.mode === 'acp' && this.acpSessionId) {
      this.sendRpcNotification('session/cancel', { sessionId: this.acpSessionId });
    } else if (this.proc && !this.proc.killed) {
      this.proc.kill('SIGTERM');
    }
    this.updateDbStatus('idle');
  }

  stop(): void {
    if (this.proc && !this.proc.killed) {
      this.proc.kill('SIGTERM');
      setTimeout(() => {
        if (this.proc && !this.proc.killed) {
          this.proc.kill('SIGKILL');
        }
      }, 1500);
    }
    this.proc = null;
    this.initialized = false;
    this.updateDbStatus('stopped');
  }
}

class AcpManager {
  private runtimes = new Map<string, AcpSessionRuntime>();

  getOrCreate(sessionId: string): AcpSessionRuntime | null {
    const existing = this.runtimes.get(sessionId);
    if (existing) return existing;

    const db = getDb();
    const row = db
      .prepare(
        `SELECT s.id, s.mode, p.root_path
         FROM agent_sessions s
         JOIN projects p ON p.id = s.project_id
         WHERE s.id = ?`,
      )
      .get(sessionId) as { id: string; mode: AgentMode; root_path: string } | undefined;

    if (!row) return null;
    const runtime = new AcpSessionRuntime(row.id, row.root_path, row.mode);
    this.runtimes.set(sessionId, runtime);
    return runtime;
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
