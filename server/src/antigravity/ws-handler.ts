import type { IncomingMessage } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  authenticateSessionToken,
  logAudit,
  parseCookieHeader,
  SESSION_COOKIE_NAME,
} from '../auth/session.js';
import { getProjectById } from '../projects/routes.js';
import { acpManager, type AcpEvent } from './acp-bridge.js';
import { PtySession } from './pty-manager.js';
import { findCodexSession } from '../codex/provider.js';

function checkWsOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = req.headers.host;
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function attachWebSocketServer(app: FastifyInstance): () => void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });
  const activePtys = new Set<PtySession>();

  app.server.on('upgrade', (req, socket, head) => {
    if (!checkWsOrigin(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    const rawToken = parseCookieHeader(req.headers.cookie, SESSION_COOKIE_NAME);
    const user = authenticateSessionToken(rawToken);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname !== '/ws/acp' && url.pathname !== '/ws/pty') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      if (url.pathname === '/ws/acp') {
        handleAcpSocket(ws, url, user.id);
      } else {
        handlePtySocket(ws, url, user.id, req.socket.remoteAddress || null, activePtys);
      }
    });
  });

  return () => {
    for (const ptySession of activePtys) {
      ptySession.kill();
    }
    activePtys.clear();
    acpManager.stopAll();
    wss.close();
  };
}

function handleAcpSocket(ws: WebSocket, url: URL, userId: string): void {
  const sessionId = url.searchParams.get('sessionId');
  if (!sessionId) {
    ws.send(JSON.stringify({ type: 'error', payload: { message: 'sessionId is required' } }));
    ws.close();
    return;
  }

  const runtime = acpManager.getOrCreate(sessionId, userId) ?? findCodexSession(sessionId, userId);
  if (!runtime) {
    ws.send(JSON.stringify({ type: 'error', payload: { message: 'Agent session not found' } }));
    ws.close();
    return;
  }

  ws.send(
    JSON.stringify({
      type: 'status',
      sessionId,
      payload: { status: runtime.getStatus(), mode: runtime.mode },
    }),
  );

  const onEvent = (ev: AcpEvent) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(ev));
    }
  };
  runtime.on('event', onEvent);

  ws.on('message', async (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf8')) as {
        type: string;
        text?: string;
        modelId?: string;
        rpcId?: number | string;
        optionId?: string | null;
      };
      if (msg.type === 'prepare') {
        await runtime.prepare();
      } else if (msg.type === 'set_model' && typeof msg.modelId === 'string' && msg.modelId.length <= 256) {
        await runtime.setModel(msg.modelId);
      } else if (msg.type === 'prompt' && typeof msg.text === 'string' && msg.text.length <= 16000) {
        await runtime.sendPrompt(msg.text);
      } else if (msg.type === 'cancel') {
        runtime.cancel();
      } else if (msg.type === 'permission_response' && msg.rpcId !== undefined) {
        runtime.sendPermissionResponse(msg.rpcId, msg.optionId ?? null);
      }
    } catch {
      // Ignore malformed messages
    }
  });

  ws.on('close', () => {
    runtime.off('event', onEvent);
  });
}

function handlePtySocket(
  ws: WebSocket,
  url: URL,
  userId: string,
  ip: string | null,
  activePtys: Set<PtySession>,
): void {
  const projectId = url.searchParams.get('projectId');
  const cols = Number(url.searchParams.get('cols') || 80);
  const rows = Number(url.searchParams.get('rows') || 24);

  if (!projectId) {
    ws.send(JSON.stringify({ type: 'error', message: 'projectId is required' }));
    ws.close();
    return;
  }

  const project = getProjectById(projectId);
  if (!project) {
    ws.send(JSON.stringify({ type: 'error', message: 'Project not found' }));
    ws.close();
    return;
  }

  let ptySession: PtySession;
  try {
    ptySession = new PtySession(project.root_path, cols, rows);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to spawn terminal';
    ws.send(JSON.stringify({ type: 'error', message: msg }));
    ws.close();
    return;
  }

  activePtys.add(ptySession);
  logAudit(userId, 'pty.open', project.root_path, ip);

  ptySession.on('data', (data: string) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'data', data }));
    }
  });

  ptySession.on('exit', (code: number) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'exit', code }));
      ws.close();
    }
    activePtys.delete(ptySession);
  });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf8')) as {
        type: string;
        data?: string;
        cols?: number;
        rows?: number;
      };
      if (msg.type === 'input' && typeof msg.data === 'string') {
        ptySession.write(msg.data);
      } else if (msg.type === 'resize' && typeof msg.cols === 'number' && typeof msg.rows === 'number') {
        ptySession.resize(msg.cols, msg.rows);
      }
    } catch {
      // Ignore malformed terminal input
    }
  });

  ws.on('close', () => {
    ptySession.kill();
    activePtys.delete(ptySession);
  });
}
