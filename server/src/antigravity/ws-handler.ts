import type { IncomingMessage } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  authenticateSessionToken,
  canAccessCodex,
  logAudit,
  parseCookieHeader,
  SESSION_COOKIE_NAME,
  type AuthUser,
} from '../auth/session.js';
import { getProjectById } from '../projects/routes.js';
import { canUserAccessProject } from '../projects/access.js';
import { acpManager, type AcpEvent, type PromptAttachment } from './acp-bridge.js';
import { ptyManager, type PtySession } from './pty-manager.js';
import { findCodexSession } from '../codex/provider.js';
import { getDb } from '../db/index.js';
import { resolveSkillAttachments } from '../skills/routes.js';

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

function parseAttachments(raw: unknown): PromptAttachment[] {
  if (!Array.isArray(raw)) return [];
  const valid: PromptAttachment[] = [];
  let totalLen = 0;
  for (const item of raw.slice(0, 5)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    const mimeType = typeof obj.mimeType === 'string' ? obj.mimeType.trim() : '';
    const kind = obj.kind;
    const data = obj.data;
    const size = obj.size;
    if (
      !name || name.length > 256 ||
      !mimeType || mimeType.length > 128 ||
      (kind !== 'image' && kind !== 'audio' && kind !== 'text' && kind !== 'file') ||
      typeof data !== 'string' || data.length > 6_000_000 ||
      typeof size !== 'number' || !Number.isFinite(size) || size < 0
    ) {
      continue;
    }
    if (totalLen + data.length > 12_000_000) break;
    totalLen += data.length;
    valid.push({ name, mimeType, kind, data, size });
  }
  return valid;
}

export function attachWebSocketServer(app: FastifyInstance): () => void {
  const acpWss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
  const ptyWss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });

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
    if (url.pathname === '/ws/acp') {
      acpWss.handleUpgrade(req, socket, head, (ws) => {
        handleAcpSocket(ws, url, user);
      });
    } else if (url.pathname === '/ws/pty') {
      ptyWss.handleUpgrade(req, socket, head, (ws) => {
        handlePtySocket(ws, url, user, req.socket.remoteAddress || null);
      });
    } else {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
    }
  });

  return () => {
    ptyManager.stopAll();
    acpManager.stopAll();
    acpWss.close();
    ptyWss.close();
  };
}

function handleAcpSocket(ws: WebSocket, url: URL, user: AuthUser): void {
  const sessionId = url.searchParams.get('sessionId');
  if (!sessionId) {
    ws.send(JSON.stringify({ type: 'error', payload: { message: 'sessionId is required' } }));
    ws.close();
    return;
  }

  const projectRow = getDb()
    .prepare('SELECT s.project_id, s.mode, p.root_path FROM agent_sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ? AND s.user_id = ?')
    .get(sessionId, user.id) as { project_id: string; mode: string; root_path: string } | undefined;
  if (!projectRow) {
    ws.send(JSON.stringify({ type: 'error', payload: { message: 'Agent session not found' } }));
    ws.close();
    return;
  }
  if (!canUserAccessProject(user, projectRow.project_id)) {
    ws.send(JSON.stringify({ type: 'error', payload: { message: 'Access denied: project is not assigned to this account' } }));
    ws.close();
    return;
  }
  if (projectRow.mode === 'codex' && !canAccessCodex(user)) {
    ws.send(JSON.stringify({ type: 'error', payload: { message: 'Codex is restricted to the configured CODEX_OWNER account' } }));
    ws.close();
    return;
  }

  const runtime = acpManager.getOrCreate(sessionId, user.id) ?? findCodexSession(sessionId, user.id);
  if (!runtime) {
    ws.send(JSON.stringify({ type: 'error', payload: { message: 'Agent session not found' } }));
    ws.close();
    return;
  }

  const projectRoot = projectRow.root_path;

  ws.send(
    JSON.stringify({
      type: 'status',
      sessionId,
      payload: { status: runtime.getStatus(), mode: runtime.mode },
    }),
  );

  const snapshot = runtime.getSnapshot();
  if (snapshot) {
    ws.send(
      JSON.stringify({
        type: 'turn_snapshot',
        sessionId,
        payload: snapshot,
      }),
    );
  }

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
        id?: string;
        text?: string;
        modelId?: string;
        reasoningId?: string;
        mode?: string;
        attachments?: unknown;
        rpcId?: number | string;
        optionId?: string | null;
      };
      if (msg.type === 'prepare') {
        await runtime.prepare();
      } else if (msg.type === 'set_model' && typeof msg.modelId === 'string' && msg.modelId.length <= 256) {
        await runtime.setModel(msg.modelId);
      } else if (msg.type === 'set_reasoning' && typeof msg.reasoningId === 'string' && msg.reasoningId.length > 0 && msg.reasoningId.length <= 256) {
        await runtime.setReasoning(msg.reasoningId);
      } else if (msg.type === 'queue_model') {
        const modelId = typeof msg.modelId === 'string' && msg.modelId.length <= 256 ? msg.modelId : undefined;
        const reasoningId = typeof msg.reasoningId === 'string' && msg.reasoningId.length <= 256 ? msg.reasoningId : undefined;
        runtime.queueModelSelection(modelId, reasoningId);
      } else if (msg.type === 'set_execution_mode' && (msg.mode === 'review' || msg.mode === 'turbo')) {
        runtime.setExecutionMode(msg.mode);
      } else if (msg.type === 'prompt' && ((typeof msg.text === 'string' && msg.text.length <= 16000) || Array.isArray(msg.attachments))) {
        const attachments = parseAttachments(msg.attachments);
        const text = typeof msg.text === 'string' ? msg.text : '';
        const skillAttachments = resolveSkillAttachments(text, projectRoot);
        const existingNames = new Set(attachments.map((a) => a.name));
        const mergedAttachments = [
          ...attachments,
          ...skillAttachments.filter((s) => !existingNames.has(s.name)),
        ];
        await runtime.sendPrompt(text, mergedAttachments);
      } else if (msg.type === 'queue_edit' && typeof msg.id === 'string' && typeof msg.text === 'string' && msg.text.length <= 16000) {
        runtime.editQueuedPrompt(msg.id, msg.text);
      } else if (msg.type === 'queue_delete' && typeof msg.id === 'string') {
        runtime.deleteQueuedPrompt(msg.id);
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
  user: AuthUser,
  ip: string | null,
): void {
  const projectId = url.searchParams.get('projectId');
  const cols = Number(url.searchParams.get('cols') || 80);
  const rows = Number(url.searchParams.get('rows') || 24);
  const restart = url.searchParams.get('restart') === '1';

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
  if (!canUserAccessProject(user, projectId)) {
    ws.send(JSON.stringify({ type: 'error', message: 'Access denied: project is not assigned to this account' }));
    ws.close();
    return;
  }

  let ptySession: PtySession;
  let reattached: boolean;
  try {
    ({ session: ptySession, reattached } = ptyManager.getOrCreate(
      user.id,
      projectId,
      project.root_path,
      cols,
      rows,
      restart,
    ));
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to spawn terminal';
    ws.send(JSON.stringify({ type: 'error', message: msg }));
    ws.close();
    return;
  }

  if (!reattached) {
    logAudit(user.id, 'pty.open', project.root_path, ip);
  } else {
    const scrollback = ptySession.getScrollback();
    if (scrollback && ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'data', data: scrollback }));
    }
  }

  const onData = (data: string) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'data', data }));
    }
  };
  const onExit = (code: number) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'exit', code }));
      ws.close();
    }
  };

  ptySession.on('data', onData);
  ptySession.on('exit', onExit);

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

  // Detach only; keep the PTY running in the background across project/tab switches.
  ws.on('close', () => {
    ptySession.off('data', onData);
    ptySession.off('exit', onExit);
  });
}
