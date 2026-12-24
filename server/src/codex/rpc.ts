import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { config } from '../config.js';
import { applyRunAsEnv, getCliRunAs, getServiceIdentity, isDifferentFromServiceIdentity, wrapCliCommand } from '../system/cli-identity.js';

function hasPosixAcl(dirPath: string): boolean {
  if (process.platform !== 'linux') return false;
  try {
    const out = execFileSync('getfacl', ['--omit-header', '--skip-base', '--', dirPath], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return Boolean(out.trim());
  } catch {
    return false;
  }
}

export type RpcObject = Record<string, unknown>;
export const object = (value: unknown): RpcObject => value && typeof value === 'object' && !Array.isArray(value) ? value as RpcObject : {};

export const codexFileStoreArgs = ['-c', 'cli_auth_credentials_store="file"'] as const;

// Only a deployment-time or admin-configured account; never take identity from an unauthenticated request.
export function codexCommand(args: string[], runAs?: string, platform = process.platform) {
  return wrapCliCommand('codex', config.codex.bin, args, { runAs, platform });
}

export function codexLaunchEnv(home = config.codex.home): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { CODEX_HOME: home, HOME: home, USERPROFILE: home };
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return applyRunAsEnv(env, 'codex');
}

export function assertCodexProfileOwner(home = config.codex.home): void {
  const marker = path.join(home, '.agy-owner');
  if (!fs.lstatSync(home).isDirectory() || !fs.lstatSync(marker).isFile() || fs.readFileSync(marker, 'utf8') !== config.codex.owner) throw new Error('Invalid Codex profile');
}

export class CodexRpc extends EventEmitter {
  private proc;
  private seq = 0;
  private closed = false;
  private pending = new Map<number, { settle: (error: Error | null, value?: RpcObject) => void }>();
  readonly launchedRunAs: string;
  readonly exited: Promise<void>;
  readonly ready: Promise<RpcObject>;

  constructor(home: string) {
    super();
    const effectiveRunAs = getCliRunAs('codex');
    this.launchedRunAs = effectiveRunAs || getServiceIdentity().label;
    const delegated = isDifferentFromServiceIdentity(effectiveRunAs);
    if (!fs.existsSync(home)) {
      if (delegated && (home === config.codex.home || process.geteuid?.() !== 0)) {
        throw new Error(`Provision the Codex profile owned by ${effectiveRunAs} before starting Codex`);
      }
      fs.mkdirSync(home, { mode: 0o700 });
      const marker = path.join(home, '.agy-owner');
      fs.writeFileSync(marker, config.codex.owner, { flag: 'wx', mode: 0o600 });
      if (delegated) execFileSync('/usr/bin/chown', [effectiveRunAs, '--', marker, home], { timeout: 5000 });
    }
    assertCodexProfileOwner(home);
    const mode = fs.lstatSync(home).mode & 0o777;
    if (mode !== 0o700) {
      const acl = hasPosixAcl(home);
      if (acl) {
        if ((mode & 0o007) !== 0) {
          if (!delegated) fs.chmodSync(home, mode & 0o770);
          else throw new Error('Codex profile must not be world-accessible');
        }
      } else if (!delegated) {
        fs.chmodSync(home, 0o700);
      } else if ((mode & 0o077) !== 0) {
        throw new Error('Codex profile must be private');
      }
    }
    const command = codexCommand([...codexFileStoreArgs, 'app-server']);
    this.proc = spawn(command.bin, command.args, {
      cwd: home, env: codexLaunchEnv(home), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    this.exited = new Promise<void>(resolve => { this.proc.once('close', () => resolve()); });
    let stderrBuf = '';
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk: string) => {
      if (stderrBuf.length < 1024) stderrBuf += chunk.slice(0, 1024 - stderrBuf.length);
    });
    let buffer = '';
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 4 * 1024 * 1024) { this.stop(); return; }
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try { this.receive(object(JSON.parse(line))); } catch { this.stop(); return; }
      }
    });
    const firstStderrLine = () => stripVTControlCharacters(stderrBuf)
      .split(/\r?\n/)
      .map(l => l.trim())
      .find(Boolean)
      ?.slice(0, 220) ?? '';
    this.proc.on('error', (err) => {
      const msg = err instanceof Error ? err.message : 'spawn failed';
      console.error('[codex] process error:', msg);
      this.stop(`Codex spawn error: ${msg}`);
    });
    this.proc.stdin.on('error', () => this.stop());
    this.proc.on('exit', (code, signal) => {
      const line = firstStderrLine();
      if ((code !== 0 && code !== null) || line) {
        console.error(`[codex] process exited (code=${code}, signal=${signal})${line ? `: ${line}` : ''}`);
      }
      this.stop(line ? `Codex exited (${code ?? signal}): ${line}` : undefined);
    });
    this.ready = this.call('initialize', { clientInfo: { name: 'agy_control', title: 'AGY Control', version: '0.1.0' } }).then(result => {
      this.write({ method: 'initialized' });
      return result;
    });
  }

  get pid(): number | null {
    return !this.closed && typeof this.proc.pid === 'number' ? this.proc.pid : null;
  }

  call(method: string, params?: RpcObject, timeout = 20_000): Promise<RpcObject> {
    return new Promise((resolve, reject) => {
      if (this.closed) { reject(new Error('Codex process is unavailable')); return; }
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Codex timed out'));
        this.stop();
      }, timeout);
      this.pending.set(id, { settle: (error, value) => {
        clearTimeout(timer);
        if (error) reject(error); else resolve(value ?? {});
      } });
      this.write({ id, method, params });
    });
  }

  stop(reason?: string) {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.pending.values()) entry.settle(new Error(reason || 'Codex process stopped'));
    this.pending.clear();
    this.proc.kill();
    const proc = this.proc;
    setTimeout(() => { if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL'); }, 1500).unref();
    this.emit('stopped');
  }

  private write(value: RpcObject) { if (!this.closed) this.proc.stdin.write(JSON.stringify(value) + '\n'); }

  private receive(packet: RpcObject) {
    if (typeof packet.method === 'string') {
      if (packet.id !== undefined) {
        // Read-only mode never grants tool approval or accepts interactive server requests.
        this.write({ id: packet.id, error: { code: -32601, message: 'Interactive requests are not supported' } });
      } else this.emit('notification', packet.method, object(packet.params));
    } else if (typeof packet.id === 'number') {
      const entry = this.pending.get(packet.id);
      this.pending.delete(packet.id);
      entry?.settle(packet.error ? new Error('Codex RPC request failed') : null, object(packet.result));
    }
  }
}
