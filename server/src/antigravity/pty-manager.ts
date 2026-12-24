import { EventEmitter } from 'node:events';
import path from 'node:path';
import pty, { type IPty } from 'node:pty';
import { assertPathInAllowedRoots } from '../projects/fs-safe.js';

const MAX_SCROLLBACK_CHARS = 128 * 1024;
const MAX_TERMINALS_PER_PROJECT = 12;
const TERMINAL_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export function isValidTerminalId(id: string): boolean {
  return TERMINAL_ID_RE.test(id);
}

export type TerminalSummary = {
  id: string;
  shellName: string;
  alive: boolean;
  createdAt: number;
};

export class PtySession extends EventEmitter {
  private term: IPty | null = null;
  private scrollback = '';
  readonly id: string;
  readonly userId: string;
  readonly projectId: string;
  readonly projectRoot: string;
  readonly shellName: string;
  readonly createdAt: number;

  constructor(id: string, userId: string, projectId: string, projectRoot: string, cols = 80, rows = 24) {
    super();
    this.id = id;
    this.userId = userId;
    this.projectId = projectId;
    this.projectRoot = assertPathInAllowedRoots(projectRoot);
    this.createdAt = Date.now();
    const shell =
      process.platform === 'win32'
        ? process.env.COMSPEC || 'powershell.exe'
        : process.env.SHELL || '/bin/bash';
    this.shellName = path.basename(shell).replace(/\.exe$/i, '').toLowerCase() || 'shell';
    const args = process.platform === 'win32' ? [] : ['-l'];

    this.term = pty.spawn(shell, args, {
      name: 'xterm-256color',
      cols: Math.max(20, Math.min(300, cols)),
      rows: Math.max(8, Math.min(120, rows)),
      cwd: this.projectRoot,
      env: {
        ...process.env,
        TERM: 'xterm-256color',
      } as Record<string, string>,
    });

    this.term.onData((data) => {
      this.scrollback += data;
      if (this.scrollback.length > MAX_SCROLLBACK_CHARS) {
        this.scrollback = this.scrollback.slice(this.scrollback.length - MAX_SCROLLBACK_CHARS);
      }
      this.emit('data', data);
    });

    this.term.onExit(({ exitCode }) => {
      this.term = null;
      this.emit('exit', exitCode);
    });
  }

  isAlive(): boolean {
    return this.term !== null;
  }

  getScrollback(): string {
    return this.scrollback;
  }

  write(data: string): void {
    this.term?.write(data);
  }

  resize(cols: number, rows: number): void {
    if (!this.term) return;
    const safeCols = Math.max(20, Math.min(300, Math.floor(cols)));
    const safeRows = Math.max(8, Math.min(120, Math.floor(rows)));
    this.term.resize(safeCols, safeRows);
  }

  kill(): void {
    if (this.term) {
      try {
        this.term.kill();
      } catch {
        // Ignore already-exited pty
      }
      this.term = null;
    }
  }
}

class PtyManager {
  private sessions = new Map<string, PtySession>();

  list(userId: string, projectId: string): TerminalSummary[] {
    const items: TerminalSummary[] = [];
    for (const session of this.sessions.values()) {
      if (session.userId === userId && session.projectId === projectId && session.isAlive()) {
        items.push({
          id: session.id,
          shellName: session.shellName,
          alive: true,
          createdAt: session.createdAt,
        });
      }
    }
    return items.sort((a, b) => a.createdAt - b.createdAt);
  }

  getOrCreate(
    userId: string,
    projectId: string,
    projectRoot: string,
    terminalId: string,
    cols: number,
    rows: number,
    restart = false,
  ): { session: PtySession; reattached: boolean } {
    if (!isValidTerminalId(terminalId)) {
      throw new Error('Invalid terminal ID');
    }
    const key = `${userId}:${projectId}:${terminalId}`;
    const existing = this.sessions.get(key);
    if (existing && !restart && existing.isAlive()) {
      existing.resize(cols, rows);
      return { session: existing, reattached: true };
    }
    if (existing) {
      existing.kill();
      this.sessions.delete(key);
    } else if (this.list(userId, projectId).length >= MAX_TERMINALS_PER_PROJECT) {
      throw new Error('Maximum number of terminals reached for this project');
    }
    const session = new PtySession(terminalId, userId, projectId, projectRoot, cols, rows);
    this.sessions.set(key, session);
    session.once('exit', () => {
      if (this.sessions.get(key) === session) {
        this.sessions.delete(key);
      }
    });
    return { session, reattached: false };
  }

  kill(userId: string, projectId: string, terminalId: string): boolean {
    if (!isValidTerminalId(terminalId)) return false;
    const key = `${userId}:${projectId}:${terminalId}`;
    const session = this.sessions.get(key);
    if (!session) return false;
    session.kill();
    this.sessions.delete(key);
    return true;
  }

  stopAll(): void {
    for (const session of this.sessions.values()) {
      session.kill();
    }
    this.sessions.clear();
  }
}

export const ptyManager = new PtyManager();
