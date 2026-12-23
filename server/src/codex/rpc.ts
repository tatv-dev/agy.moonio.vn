import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { config } from '../config.js';

export type RpcObject = Record<string, unknown>;
export const object = (value: unknown): RpcObject => value && typeof value === 'object' && !Array.isArray(value) ? value as RpcObject : {};

export const codexFileStoreArgs = ['-c', 'cli_auth_credentials_store="file"'] as const;

// Only a deployment-time, fixed unprivileged account; never take identity from a request.
export function codexCommand(args: string[], runAs = config.codex.runAs, platform = process.platform) {
  if (!runAs) return { bin: config.codex.bin, args };
  if (platform !== 'linux' || runAs !== 'agyweb:agyweb') throw new Error('Unsupported Codex account');
  return { bin: '/usr/bin/setpriv', args: [
    '--reuid=agyweb', '--regid=agyweb', '--clear-groups', '--no-new-privs', '--', config.codex.bin, ...args,
  ] };
}

export function codexLaunchEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { CODEX_HOME: config.codex.home, HOME: config.codex.home, USERPROFILE: config.codex.home };
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (config.codex.runAs) Object.assign(env, { USER: 'agyweb', LOGNAME: 'agyweb' });
  return env;
}

export function assertCodexProfileOwner(): void {
  if (!fs.lstatSync(config.codex.home).isDirectory() || !fs.lstatSync(config.codex.ownerFile).isFile() || fs.readFileSync(config.codex.ownerFile, 'utf8') !== config.codex.owner) throw new Error('Invalid Codex profile');
}

export class CodexRpc extends EventEmitter {
  private proc;
  private seq = 0;
  private closed = false;
  private pending = new Map<number, { settle: (error: Error | null, value?: RpcObject) => void }>();
  readonly ready: Promise<RpcObject>;

  constructor() {
    super();
    if (!fs.existsSync(config.codex.home)) {
      if (config.codex.runAs) throw new Error('Provision the Codex profile as agyweb before starting Codex');
      fs.mkdirSync(config.codex.home, { mode: 0o700 });
      fs.writeFileSync(config.codex.ownerFile, config.codex.owner, { flag: 'wx', mode: 0o600 });
    }
    assertCodexProfileOwner();
    if (!config.codex.runAs) fs.chmodSync(config.codex.home, 0o700);
    else if (fs.lstatSync(config.codex.home).mode & 0o077) throw new Error('Codex profile must be private');
    const command = codexCommand([...codexFileStoreArgs, 'app-server']);
    this.proc = spawn(command.bin, command.args, {
      cwd: config.codex.home, env: codexLaunchEnv(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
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
    this.proc.on('error', () => this.stop());
    this.proc.stdin.on('error', () => this.stop());
    this.proc.on('exit', () => this.stop());
    this.ready = this.call('initialize', { clientInfo: { name: 'agy_control', title: 'AGY Control', version: '0.1.0' } }).then(result => {
      this.write({ method: 'initialized' });
      return result;
    });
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

  stop() {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.pending.values()) entry.settle(new Error('Codex process stopped'));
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
