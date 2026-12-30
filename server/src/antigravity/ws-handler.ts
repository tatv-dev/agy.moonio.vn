import { createDelegation } from '../orchestration/registry.js';
import { hasProfileAccess, sessionProfile } from '../codex/profiles.js';
import type { IncomingMessage } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  authenticateSessionToken,
  logAudit,
  parseCookieHeader,
  SESSION_COOKIE_NAME,
  type AuthUser,
} from '../auth/session.js';
import { getProjectById } from '../projects/routes.js';
import { canUserAccessProject } from '../projects/access.js';
import { acpManager, type AcpEvent, type PromptAttachment } from './acp-bridge.js';
import { isValidTerminalId, ptyManager, type PtySession } from './pty-manager.js';
import { findCodexSession } from '../codex/provider.js';
import { getDb } from '../db/index.js';
import { resolveSkillAttachments } from '../skills/routes.js';
import { localManager } from './local-runtime.js';
import { externalManager } from '../external/runtime.js';
import { opencodeManager } from '../orchestration/opencode-runtime.js';
import { getSshServerWithSecrets } from '../ssh/store.js';
import { openSshConnection, sftpManager } from '../ssh/connection.js';
import { isRestScriptsWorkspace } from '../rest-client/ai-policy.js';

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
  const sshWss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });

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
      if (!user.permissions.chat && !user.permissions.chatRest) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      acpWss.handleUpgrade(req, socket, head, (ws) => {
        handleAcpSocket(ws, url, user);
      });
    } else if (url.pathname === '/ws/pty') {
      if (!user.permissions.chat) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      ptyWss.handleUpgrade(req, socket, head, (ws) => {
        handlePtySocket(ws, url, user, req.socket.remoteAddress || null);
      });
    } else if (url.pathname === '/ws/ssh') {
      if (!user.permissions.ssh) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      sshWss.handleUpgrade(req, socket, head, (ws) => {
        void handleSshSocket(ws, url, user, req.socket.remoteAddress || null);
      });
    } else {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
    }
  });

  return () => {
    ptyManager.stopAll();
    sftpManager.stopAll();
    localManager.stopAll();
    acpManager.stopAll();
    externalManager.stopAll();
    opencodeManager.stopAll();
    acpWss.close();
    ptyWss.close();
    sshWss.close();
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
    .prepare('SELECT s.project_id, s.mode, s.local_model_id, p.root_path FROM agent_sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ? AND s.user_id = ?')
    .get(sessionId, user.id) as { project_id: string; mode: string; local_model_id: string | null; root_path: string } | undefined;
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
  if (!user.permissions.chat && !(user.permissions.chatRest && isRestScriptsWorkspace(projectRow.root_path))) {
    ws.send(JSON.stringify({ type: 'error', payload: { message: 'Access denied: CHAT permission is required for this project' } }));
    ws.close();
    return;
  }
  const profileId = projectRow.mode === 'codex' ? sessionProfile(sessionId) : undefined;
  if (projectRow.mode === 'codex' && (!profileId || !hasProfileAccess(user.id, profileId))) {
    ws.send(JSON.stringify({ type: 'error', payload: { message: 'Codex profile access denied' } }));
    ws.close();
    return;
  }

  const canAccessProject = () => canUserAccessProject(user, projectRow.project_id) && (!profileId || hasProfileAccess(user.id, profileId));
  if (projectRow.mode === 'local') {
    handleLocalSocket(ws, sessionId, user.id, projectRow.local_model_id, canAccessProject, projectRow.root_path);
    return;
  }

  const runtime = projectRow.mode === 'codex'
    ? findCodexSession(sessionId, user.id)
    : projectRow.mode === 'external'
      ? externalManager.getOrCreate(sessionId, user.id)
      : projectRow.mode === 'opencode'
        ? opencodeManager.getOrCreate(sessionId, user.id)
        : acpManager.getOrCreate(sessionId, user.id);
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
  if (runtime.delegation) {
    ws.send(JSON.stringify({ type: 'subagents', sessionId, payload: { items: runtime.delegation.items } }));
  }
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
      const current = getDb().prepare('SELECT mode FROM agent_sessions WHERE id = ? AND user_id = ?')
        .get(sessionId, user.id) as { mode: string } | undefined;
      if (current?.mode !== projectRow.mode || !canAccessProject()) {
        ws.close(1008, 'Session access or provider changed');
        return;
      }
      const msg = JSON.parse(raw.toString('utf8')) as {
        type: string;
        id?: string;
        text?: string;
        modelId?: string;
        reasoningId?: string;
        mode?: string;
        attachments?: unknown;
        orchestration?: unknown;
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
      } else if (
        msg.type === 'set_execution_mode' &&
        (msg.mode === 'plan' || msg.mode === 'review' || msg.mode === 'turbo')
      ) {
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
        let delegation;
        if (msg.orchestration !== undefined) {
          try {
            delegation = createDelegation(user, sessionId, projectRow.project_id, projectRoot, projectRow.mode,
              msg.orchestration, items => runtime.emit('event', { type: 'subagents', sessionId, payload: { items } }));
          } catch (err) {
            console.warn(`[Orchestrator] createDelegation failed for session ${sessionId}: ${err instanceof Error ? err.message : String(err)}`);
            onEvent({ type: 'error', sessionId, payload: { message: 'Cannot delegate. Check project permissions and AGY Orchestrator settings.' } });
            return;
          }
        }
        await runtime.sendPrompt(text, mergedAttachments, delegation);
      } else if (msg.type === 'cancel_subagent' && typeof msg.id === 'string') {
        runtime.delegation?.cancel(msg.id);
      } else if (msg.type === 'queue_edit' && typeof msg.id === 'string' && typeof msg.text === 'string' && msg.text.length <= 16000) {
        runtime.editQueuedPrompt(msg.id, msg.text);
      } else if (msg.type === 'queue_delete' && typeof msg.id === 'string') {
        runtime.deleteQueuedPrompt(msg.id);
      } else if (msg.type === 'queue_run_now' && typeof msg.id === 'string') {
        runtime.runQueuedPromptNow(msg.id);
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

function handleLocalSocket(
  ws: WebSocket,
  sessionId: string,
  userId: string,
  modelId: string | null,
  canAccessProject: () => boolean,
  projectRoot?: string,
): void {
  const runtime = localManager.getOrCreate(sessionId, userId, modelId, canAccessProject, projectRoot);
  const onEvent = (event: AcpEvent) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
  };
  const close = () => ws.close(1008, 'Local session closed');
  const send = (type: AcpEvent['type'], payload: Record<string, unknown>) => onEvent({ type, sessionId, payload });

  runtime.on('event', onEvent);
  runtime.once('dispose', close);
  send('status', { status: runtime.getStatus(), mode: runtime.mode });
  const snapshot = runtime.getSnapshot();
  if (snapshot) send('turn_snapshot', snapshot);
  // New conversations may send a prompt immediately without a prepare message.
  void runtime.prepare();

  ws.on('message', (raw) => {
    if (ws.readyState !== ws.OPEN) return;
    try {
      if (!canAccessProject()) { close(); return; }
      const msg = JSON.parse(raw.toString('utf8')) as {
        type?: string; id?: unknown; text?: unknown; modelId?: unknown; attachments?: unknown;
      };
      switch (msg.type) {
        case 'prepare': void runtime.prepare(); break;
        case 'prompt':
          if (msg.attachments != null && (!Array.isArray(msg.attachments) || msg.attachments.length > 0)) {
            runtime.rejectPrompt('Local chat does not support attachments. Paste the text into your message instead.');
            break;
          }
          runtime.sendPrompt(typeof msg.text === 'string' ? msg.text : '');
          break;
        case 'set_model':
        case 'queue_model': {
          const id = typeof msg.modelId === 'string' ? msg.modelId.trim() : '';
          if (!id || id.length > 256) { send('model_error', { message: 'Choose a listed local model.' }); break; }
          if (msg.type === 'set_model') void runtime.setModel(id);
          else runtime.queueModelSelection(id);
          break;
        }
        case 'queue_edit':
          if (typeof msg.id === 'string' && typeof msg.text === 'string') runtime.editQueuedPrompt(msg.id, msg.text);
          break;
        case 'queue_delete':
          if (typeof msg.id === 'string') runtime.deleteQueuedPrompt(msg.id);
          break;
        case 'queue_run_now':
          if (typeof msg.id === 'string') runtime.runQueuedPromptNow(msg.id);
          break;
        case 'cancel': runtime.cancel(); break;
        // Local chat has no reasoning settings, execution modes or permission RPCs.
      }
    } catch {
      // Ignore malformed messages.
    }
  });

  ws.on('close', () => {
    runtime.off('event', onEvent);
    runtime.off('dispose', close);
    localManager.release(sessionId, runtime);
  });
}

function handlePtySocket(
  ws: WebSocket,
  url: URL,
  user: AuthUser,
  ip: string | null,
): void {
  const projectId = url.searchParams.get('projectId');
  const terminalId = url.searchParams.get('terminalId') || 'default';
  const cols = Number(url.searchParams.get('cols') || 80);
  const rows = Number(url.searchParams.get('rows') || 24);
  const restart = url.searchParams.get('restart') === '1';

  if (!projectId) {
    ws.send(JSON.stringify({ type: 'error', message: 'projectId is required' }));
    ws.close();
    return;
  }
  if (!isValidTerminalId(terminalId)) {
    ws.send(JSON.stringify({ type: 'error', message: 'Invalid terminalId' }));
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
      terminalId,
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

  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify({ type: 'meta', terminalId: ptySession.id, shellName: ptySession.shellName }));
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

async function handleSshSocket(
  ws: WebSocket,
  url: URL,
  user: AuthUser,
  ip: string | null,
): Promise<void> {
  const serverId = url.searchParams.get('serverId');
  const cols = Math.max(20, Math.min(300, Number(url.searchParams.get('cols') || 80) || 80));
  const rows = Math.max(8, Math.min(120, Number(url.searchParams.get('rows') || 24) || 24));

  if (!serverId) {
    ws.send(JSON.stringify({ type: 'error', message: 'serverId is required' }));
    ws.close();
    return;
  }

  const server = getSshServerWithSecrets(user.id, serverId);
  if (!server) {
    ws.send(JSON.stringify({ type: 'error', message: 'SSH server not found' }));
    ws.close();
    return;
  }

  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify({
      type: 'status',
      state: 'connecting',
      message: server.connectionType === 'cloudflare'
        ? `Opening Cloudflare Tunnel (${server.cfHostname})…`
        : `Connecting to ${server.host}:${server.port}…`,
    }));
  }

  let conn: { client: import('ssh2').Client; close: () => void } | null = null;
  let closed = false;

  ws.on('close', () => {
    closed = true;
    conn?.close();
    conn = null;
  });

  try {
    conn = await openSshConnection(server, 15_000);
    if (closed || ws.readyState !== ws.OPEN) {
      conn.close();
      return;
    }

    logAudit(
      user.id,
      'ssh.connect',
      server.connectionType === 'cloudflare' ? `cf://${server.cfHostname}` : `${server.host}:${server.port}`,
      ip,
    );

    conn.client.shell({ term: 'xterm-256color', cols, rows }, (err, stream) => {
      if (err || !stream) {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'error', message: err?.message || 'Failed to open remote shell' }));
          ws.close();
        }
        conn?.close();
        return;
      }

      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: 'status', state: 'connected' }));
      }

      stream.on('data', (chunk: Buffer) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'data', data: chunk.toString('utf8') }));
        }
      });

      stream.stderr.on('data', (chunk: Buffer) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'data', data: chunk.toString('utf8') }));
        }
      });

      stream.on('close', (code: number | null) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'exit', code: code ?? 0 }));
          ws.close();
        }
        conn?.close();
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
            stream.write(msg.data);
          } else if (msg.type === 'resize' && typeof msg.cols === 'number' && typeof msg.rows === 'number') {
            const safeCols = Math.max(20, Math.min(300, Math.floor(msg.cols)));
            const safeRows = Math.max(8, Math.min(120, Math.floor(msg.rows)));
            stream.setWindow(safeRows, safeCols, 0, 0);
          }
        } catch {
          // Ignore malformed terminal input
        }
      });

      ws.on('close', () => {
        try {
          stream.end();
        } catch {
          // Ignore
        }
      });
    });
  } catch (err) {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'error', message: err instanceof Error ? err.message : 'SSH connection failed' }));
      ws.close();
    }
    conn?.close();
  }
}
