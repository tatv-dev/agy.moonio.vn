import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import net from 'node:net';
import { posix as pathPosix } from 'node:path';
import { Client, type SFTPWrapper } from 'ssh2';
import { config } from '../config.js';
import type { SshServerWithSecrets } from './store.js';

const CF_HOSTNAME_RE = /^[a-zA-Z0-9.-]{1,253}$/;
const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_BINARY_FILE_BYTES = 25 * 1024 * 1024;
const SFTP_IDLE_TTL_MS = 30 * 60_000;

export type SftpEntry = {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  mode: string;
  modTime: string;
};

function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed to allocate loopback port'));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function waitForBridgeReady(port: number, child: ChildProcess, timeoutMs = 15_000): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stderrBuf = '';
    let fallbackPoll: NodeJS.Timeout | null = null;
    let fallbackDelay: NodeJS.Timeout | null = null;

    const cleanup = () => {
      clearTimeout(deadline);
      if (fallbackDelay) clearTimeout(fallbackDelay);
      if (fallbackPoll) clearInterval(fallbackPoll);
      child.stdout?.off('data', onOutput);
      child.stderr?.off('data', onOutput);
      child.off('exit', onExit);
      child.off('error', onError);
    };

    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const fail = (msg: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(msg));
    };

    const onOutput = (chunk: string | Buffer) => {
      const text = chunk.toString();
      if (stderrBuf.length < 1024) stderrBuf += text.slice(0, 1024 - stderrBuf.length);
      if (/websocket listener|listening on/i.test(text)) {
        setTimeout(succeed, 150);
      }
    };

    const onExit = (code: number | null) => {
      const firstLine = stderrBuf.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      fail(firstLine ? `cloudflared exited (${code ?? 'signal'}): ${firstLine}` : `cloudflared exited (${code ?? 'signal'})`);
    };

    const onError = (err: Error) => {
      fail(`Failed to start cloudflared (${config.cloudflaredBin}): ${err.message}`);
    };

    child.stdout?.on('data', onOutput);
    child.stderr?.on('data', onOutput);
    child.once('exit', onExit);
    child.once('error', onError);

    const deadline = setTimeout(() => {
      fail('Timed out waiting for Cloudflare Tunnel TCP bridge');
    }, timeoutMs);

    const tryConnect = () => {
      if (settled) return;
      const socket = net.connect({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        succeed();
      });
      socket.once('error', () => {
        socket.destroy();
      });
    };

    fallbackDelay = setTimeout(() => {
      if (settled) return;
      tryConnect();
      fallbackPoll = setInterval(tryConnect, 250);
    }, 1200);
  });
}

type SharedBridge = {
  hostname: string;
  port: number;
  child: ChildProcess;
  refs: number;
  idleTimer: NodeJS.Timeout | null;
  readyPromise: Promise<void>;
  recentLogs: string[];
  closeNow: () => void;
};

const cfBridges = new Map<string, SharedBridge>();

export function stopAllCloudflareBridges(): void {
  for (const bridge of cfBridges.values()) {
    bridge.closeNow();
  }
  cfBridges.clear();
}

export async function acquireCloudflareBridge(
  cfHostname: string,
  timeoutMs = 15_000,
): Promise<{ port: number; release: () => void; invalidate: () => void; getLastError: () => string | null }> {
  if (!CF_HOSTNAME_RE.test(cfHostname)) {
    throw new Error('Invalid Cloudflare Tunnel hostname');
  }

  let bridge = cfBridges.get(cfHostname);
  if (bridge && bridge.child.exitCode === null && bridge.child.signalCode === null) {
    if (bridge.idleTimer) {
      clearTimeout(bridge.idleTimer);
      bridge.idleTimer = null;
    }
    bridge.refs += 1;
  } else {
    const port = await allocateLoopbackPort();
    const child = spawn(
      config.cloudflaredBin,
      ['access', 'tcp', '--hostname', cfHostname, '--url', `127.0.0.1:${port}`],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );

    const recentLogs: string[] = [];
    const appendLogs = (chunk: string | Buffer) => {
      for (const rawLine of chunk.toString().split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        recentLogs.push(line);
        if (recentLogs.length > 10) recentLogs.shift();
        if (/\berr\b|error|failed|denied|refused|403|404|502|503/i.test(line)) {
          console.error(`[ssh/cloudflared] ${cfHostname}: ${line}`);
        }
      }
    };
    child.stdout?.on('data', appendLogs);
    child.stderr?.on('data', appendLogs);

    const closeNow = () => {
      if (bridge && bridge.idleTimer) {
        clearTimeout(bridge.idleTimer);
        bridge.idleTimer = null;
      }
      if (cfBridges.get(cfHostname) === bridge) {
        cfBridges.delete(cfHostname);
      }
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }, 1500).unref();
      }
    };

    const readyPromise = waitForBridgeReady(port, child, Math.min(timeoutMs, 15_000)).catch((err) => {
      closeNow();
      throw err;
    });

    bridge = {
      hostname: cfHostname,
      port,
      child,
      refs: 1,
      idleTimer: null,
      readyPromise,
      recentLogs,
      closeNow,
    };
    cfBridges.set(cfHostname, bridge);

    child.once('exit', () => {
      if (cfBridges.get(cfHostname) === bridge) {
        cfBridges.delete(cfHostname);
      }
    });
  }

  const activeBridge = bridge;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    activeBridge.refs = Math.max(0, activeBridge.refs - 1);
    if (activeBridge.refs === 0 && cfBridges.get(cfHostname) === activeBridge) {
      if (activeBridge.idleTimer) clearTimeout(activeBridge.idleTimer);
      activeBridge.idleTimer = setTimeout(() => {
        if (activeBridge.refs === 0) activeBridge.closeNow();
      }, 30_000);
      activeBridge.idleTimer.unref();
    }
  };

  const invalidate = () => {
    released = true;
    activeBridge.closeNow();
  };

  const getLastError = () => {
    const match = [...activeBridge.recentLogs]
      .reverse()
      .find((l) => /\berr\b|error|failed|denied|refused|timeout|403|404|502|503|websocket/i.test(l));
    return match ?? null;
  };

  try {
    await activeBridge.readyPromise;
    return { port: activeBridge.port, release, invalidate, getLastError };
  } catch (err) {
    release();
    throw err;
  }
}

function connectSshOnce(
  server: SshServerWithSecrets,
  timeoutMs: number,
  resetBridgeOnHandshakeError = false,
): Promise<{ client: Client; close: () => void }> {
  return (async () => {
    let bridge: { port: number; release: () => void; invalidate: () => void; getLastError: () => string | null } | null = null;
    let host = server.host;
    let port = server.port;

    if (server.connectionType === 'cloudflare') {
      bridge = await acquireCloudflareBridge(server.cfHostname, timeoutMs);
      host = '127.0.0.1';
      port = bridge.port;
    } else if (!host) {
      throw new Error('SSH host is required');
    }

    const client = new Client();
    const close = () => {
      try {
        client.end();
      } catch {
        // Ignore
      }
      bridge?.release();
      bridge = null;
    };

    client.once('close', () => {
      bridge?.release();
      bridge = null;
    });

    return new Promise<{ client: Client; close: () => void }>((resolve, reject) => {
      let settled = false;
      const onReady = () => {
        if (settled) return;
        settled = true;
        client.off('error', onError);
        resolve({ client, close });
      };
      const onError = (err: Error) => {
        if (settled) return;
        settled = true;
        client.off('ready', onReady);
        const cfErr = bridge?.getLastError() ?? null;
        if (resetBridgeOnHandshakeError && /Connection lost before handshake|ECONNRESET|EPIPE|Timed out while waiting for handshake/i.test(err.message)) {
          bridge?.invalidate();
          bridge = null;
        }
        close();
        if (cfErr) {
          reject(new Error(`${err.message} (cloudflared: ${cfErr})`));
        } else {
          reject(err);
        }
      };

      client.once('ready', onReady);
      client.once('error', onError);

      try {
        if (server.authMethod === 'password') {
          if (!server.password) {
            throw new Error('SSH password is not configured');
          }
        } else if (!server.privateKey) {
          throw new Error('SSH private key is not configured');
        }

        client.connect({
          host,
          port,
          username: server.sshUser,
          readyTimeout: timeoutMs,
          keepaliveInterval: 15_000,
          keepaliveCountMax: 3,
          ...(server.authMethod === 'password'
            ? { password: server.password }
            : {
                privateKey: server.privateKey,
                ...(server.passphrase ? { passphrase: server.passphrase } : {}),
              }),
        });
      } catch (err) {
        onError(err instanceof Error ? err : new Error('Failed to start SSH connection'));
      }
    });
  })();
}

export async function openSshConnection(
  server: SshServerWithSecrets,
  timeoutMs = 20_000,
  opts?: { retry?: boolean },
): Promise<{ client: Client; close: () => void }> {
  const canRetry = opts?.retry !== false;
  try {
    return await connectSshOnce(server, timeoutMs, canRetry);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (canRetry && /Connection lost before handshake|ECONNRESET|EPIPE|Timed out while waiting for handshake/i.test(msg)) {
      await new Promise((r) => setTimeout(r, 600));
      return connectSshOnce(server, timeoutMs, false);
    }
    throw err;
  }
}

type SftpSession = {
  id: string;
  userId: string;
  serverId: string;
  client: Client;
  sftp: SFTPWrapper;
  close: () => void;
  lastUsedAt: number;
};

function normalizePosix(p: string): string {
  if (!p) return '/';
  const normalized = pathPosix.normalize(p.startsWith('/') ? p : `/${p}`);
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
}

class SftpManager {
  private sessions = new Map<string, SftpSession>();
  private cleanupTimer: NodeJS.Timeout | null = null;

  private ensureTimer() {
    if (this.cleanupTimer) return;
    this.cleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [id, s] of this.sessions) {
        if (now - s.lastUsedAt > SFTP_IDLE_TTL_MS) {
          this.sessions.delete(id);
          s.close();
        }
      }
    }, 60_000);
    this.cleanupTimer.unref();
  }

  async open(userId: string, server: SshServerWithSecrets): Promise<{ sessionId: string; homeDir: string }> {
    this.ensureTimer();
    const { client, close } = await openSshConnection(server);
    const sftp = await new Promise<SFTPWrapper>((resolve, reject) => {
      client.sftp((err, wrapper) => (err ? reject(err) : resolve(wrapper)));
    }).catch((err) => {
      close();
      throw err;
    });

    const homeDir = await new Promise<string>((resolve) => {
      sftp.realpath('.', (err, abs) => resolve(!err && abs ? normalizePosix(abs) : '/'));
    });

    const sessionId = crypto.randomUUID();
    const session: SftpSession = {
      id: sessionId,
      userId,
      serverId: server.id,
      client,
      sftp,
      close,
      lastUsedAt: Date.now(),
    };
    this.sessions.set(sessionId, session);
    client.once('close', () => {
      if (this.sessions.get(sessionId) === session) {
        this.sessions.delete(sessionId);
      }
    });
    return { sessionId, homeDir };
  }

  private get(userId: string, sessionId: string): SftpSession {
    const s = this.sessions.get(sessionId);
    if (!s || s.userId !== userId) {
      throw new Error('SFTP session not found or expired');
    }
    s.lastUsedAt = Date.now();
    return s;
  }

  close(userId: string, sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (!s || s.userId !== userId) return;
    this.sessions.delete(sessionId);
    s.close();
  }

  async list(userId: string, sessionId: string, dirPath: string): Promise<{ path: string; entries: SftpEntry[] }> {
    const { sftp } = this.get(userId, sessionId);
    const target = normalizePosix(dirPath || '/');
    const items = await new Promise<import('ssh2').FileEntryWithStats[]>((resolve, reject) => {
      sftp.readdir(target, (err, list) => (err ? reject(err) : resolve(list)));
    });

    const entries: SftpEntry[] = items
      .filter((item) => item.filename !== '.' && item.filename !== '..')
      .map((item) => {
        const isDir = (item.attrs.mode & 0o170000) === 0o040000;
        const mode = '0' + (item.attrs.mode & 0o777).toString(8).padStart(3, '0');
        const mtimeSec = typeof item.attrs.mtime === 'number' ? item.attrs.mtime : 0;
        return {
          name: item.filename,
          path: pathPosix.join(target, item.filename),
          isDir,
          size: item.attrs.size ?? 0,
          mode,
          modTime: mtimeSec > 0 ? new Date(mtimeSec * 1000).toISOString() : '',
        };
      });

    return { path: target, entries };
  }

  async mkdir(userId: string, sessionId: string, dirPath: string): Promise<void> {
    const { sftp } = this.get(userId, sessionId);
    const target = normalizePosix(dirPath);
    await new Promise<void>((resolve, reject) => {
      sftp.mkdir(target, (err) => (err ? reject(err) : resolve()));
    });
  }

  async rename(userId: string, sessionId: string, oldPath: string, newPath: string): Promise<void> {
    const { sftp } = this.get(userId, sessionId);
    await new Promise<void>((resolve, reject) => {
      sftp.rename(normalizePosix(oldPath), normalizePosix(newPath), (err) => (err ? reject(err) : resolve()));
    });
  }

  async remove(userId: string, sessionId: string, targetPath: string, isDir: boolean): Promise<void> {
    const { sftp } = this.get(userId, sessionId);
    const target = normalizePosix(targetPath);
    if (target === '/' || !target) throw new Error('Cannot delete root directory');

    const unlinkFile = (p: string) =>
      new Promise<void>((resolve, reject) => sftp.unlink(p, (err) => (err ? reject(err) : resolve())));
    const rmdirEmpty = (p: string) =>
      new Promise<void>((resolve, reject) => sftp.rmdir(p, (err) => (err ? reject(err) : resolve())));
    const readdir = (p: string) =>
      new Promise<import('ssh2').FileEntryWithStats[]>((resolve, reject) =>
        sftp.readdir(p, (err, list) => (err ? reject(err) : resolve(list))),
      );

    if (!isDir) {
      await unlinkFile(target);
      return;
    }

    const removeRecursive = async (dir: string) => {
      const children = await readdir(dir);
      for (const child of children) {
        if (child.filename === '.' || child.filename === '..') continue;
        const childPath = pathPosix.join(dir, child.filename);
        const childIsDir = (child.attrs.mode & 0o170000) === 0o040000;
        if (childIsDir) await removeRecursive(childPath);
        else await unlinkFile(childPath);
      }
      await rmdirEmpty(dir);
    };

    await removeRecursive(target);
  }

  async readText(userId: string, sessionId: string, filePath: string): Promise<string> {
    const { sftp } = this.get(userId, sessionId);
    const target = normalizePosix(filePath);
    const stats = await new Promise<import('ssh2').Stats>((resolve, reject) => {
      sftp.stat(target, (err, st) => (err ? reject(err) : resolve(st)));
    });
    if (stats.size > MAX_TEXT_FILE_BYTES) {
      throw new Error('File exceeds 2 MB editor limit');
    }
    const buf = await new Promise<Buffer>((resolve, reject) => {
      sftp.readFile(target, (err, data) => (err ? reject(err) : resolve(data)));
    });
    return buf.toString('utf8');
  }

  async writeText(userId: string, sessionId: string, filePath: string, content: string): Promise<void> {
    const { sftp } = this.get(userId, sessionId);
    const target = normalizePosix(filePath);
    const buf = Buffer.from(content, 'utf8');
    if (buf.length > MAX_TEXT_FILE_BYTES) {
      throw new Error('Content exceeds 2 MB editor limit');
    }
    await new Promise<void>((resolve, reject) => {
      sftp.writeFile(target, buf, (err) => (err ? reject(err) : resolve()));
    });
  }

  async readBuffer(userId: string, sessionId: string, filePath: string): Promise<Buffer> {
    const { sftp } = this.get(userId, sessionId);
    const target = normalizePosix(filePath);
    const stats = await new Promise<import('ssh2').Stats>((resolve, reject) => {
      sftp.stat(target, (err, st) => (err ? reject(err) : resolve(st)));
    });
    if (stats.size > MAX_BINARY_FILE_BYTES) {
      throw new Error('File exceeds 25 MB download limit');
    }
    return new Promise<Buffer>((resolve, reject) => {
      sftp.readFile(target, (err, data) => (err ? reject(err) : resolve(data)));
    });
  }

  async writeBuffer(
    userId: string,
    sessionId: string,
    dirPath: string,
    filename: string,
    buf: Buffer,
  ): Promise<void> {
    if (!filename || filename.includes('/') || filename.includes('\\') || filename === '.' || filename === '..') {
      throw new Error('Invalid filename');
    }
    if (buf.length > MAX_BINARY_FILE_BYTES) {
      throw new Error('File exceeds 25 MB upload limit');
    }
    const { sftp } = this.get(userId, sessionId);
    const target = pathPosix.join(normalizePosix(dirPath), filename);
    await new Promise<void>((resolve, reject) => {
      sftp.writeFile(target, buf, (err) => (err ? reject(err) : resolve()));
    });
  }

  stopAll(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    for (const s of this.sessions.values()) {
      s.close();
    }
    this.sessions.clear();
    stopAllCloudflareBridges();
  }
}

export const sftpManager = new SftpManager();
