import { EventEmitter } from 'node:events';
import pty, { type IPty } from 'node-pty';
import { assertPathInAllowedRoots } from '../projects/fs-safe.js';

const MAX_SCROLLBACK_CHARS = 128 * 1024;

export class PtySession extends EventEmitter {
  private term: IPty | null = null;
  private scrollback = '';
  readonly projectRoot: string;

  constructor(projectRoot: string, cols = 80, rows = 24) {
    super();
    this.projectRoot = assertPathInAllowedRoots(projectRoot);
    const shell =
      process.platform === 'win32'
        ? process.env.COMSPEC || 'powershell.exe'
        : process.env.SHELL || '/bin/bash';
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

  getOrCreate(
    userId: string,
    projectId: string,
    projectRoot: string,
    cols: number,
    rows: number,
    restart = false,
  ): { session: PtySession; reattached: boolean } {
    const key = `${userId}:${projectId}`;
    const existing = this.sessions.get(key);
    if (existing && !restart && existing.isAlive()) {
      existing.resize(cols, rows);
      return { session: existing, reattached: true };
    }
    if (existing) {
      existing.kill();
      this.sessions.delete(key);
    }
    const session = new PtySession(projectRoot, cols, rows);
    this.sessions.set(key, session);
    session.once('exit', () => {
      if (this.sessions.get(key) === session) {
        this.sessions.delete(key);
      }
    });
    return { session, reattached: false };
  }

  stopAll(): void {
    for (const session of this.sessions.values()) {
      session.kill();
    }
    this.sessions.clear();
  }
}

export const ptyManager = new PtyManager();
