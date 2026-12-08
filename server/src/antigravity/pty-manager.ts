import { EventEmitter } from 'node:events';
import pty, { type IPty } from 'node-pty';
import { assertPathInAllowedRoots } from '../projects/fs-safe.js';

export class PtySession extends EventEmitter {
  private term: IPty | null = null;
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
      this.emit('data', data);
    });

    this.term.onExit(({ exitCode }) => {
      this.emit('exit', exitCode);
      this.term = null;
    });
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
