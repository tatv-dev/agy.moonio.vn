import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getDb } from '../db/index.js';
import { hashToken } from './crypto.js';
import { config } from '../config.js';

export const SESSION_COOKIE_NAME = 'agy_session';

export interface ToolPermissions {
  chat: boolean;
  chatRest: boolean;
  rest: boolean;
  db: boolean;
  ssh: boolean;
}

export interface AuthUser {
  id: string;
  username: string;
  role: 'admin' | 'viewer';
  sessionId: string;
  permissions: ToolPermissions;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthUser;
  }
}

// Store only event IDs in async context, never the request or its credentials.
const auditIds = new AsyncLocalStorage<string[]>();
const requestEvents = new WeakMap<FastifyRequest, string[]>();

export function registerAuditHooks(app: FastifyInstance) {
  app.addHook('onRequest', (req, _reply, done) => {
    const ids: string[] = [];
    requestEvents.set(req, ids);
    auditIds.run(ids, done);
  });
  app.addHook('onResponse', async (req, reply) => {
    const ids = requestEvents.get(req) ?? [];
    const route = req.routeOptions.url;
    if (!route?.startsWith('/api/')) return;
    const status = reply.statusCode;
    // Fill gaps in explicit domain events. Exclude reads and automatic device saves.
    if (!ids.length && req.authUser) {
      const write = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
      const tool = /^\/api\/(rest|db|ssh)\//.test(route) && route !== '/api/rest/device-state';
      if (status === 403 || (write && (tool || status >= 400))) {
        const operation = route.slice(5).split('/').filter(part => !part.startsWith(':')).join('.');
        const action = status === 403 ? 'access.denied' : `${operation}.${req.method.toLowerCase()}`;
        auditIds.run(ids, () => logAudit(req.authUser!.id, action, '', req.ip));
      }
    }
    if (!ids.length) return;
    try {
      const update = getDb().prepare('UPDATE audit_logs SET method = ?, route = ?, status_code = ?, duration_ms = ? WHERE id = ?');
      for (const id of ids) update.run(req.method, route, status, Math.round(reply.elapsedTime), id);
    } catch { req.log.warn('Could not record audit response metadata'); }
  });
}

export function logAudit(
  userId: string | null,
  action: string,
  target: string,
  ipAddress: string | null,
): void {
  try {
    const db = getDb();
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO audit_logs (id, user_id, actor, action, target, ip_address, created_at)
       VALUES (?, ?, (SELECT username FROM users WHERE id = ?), ?, ?, ?, ?)`,
    ).run(id, userId, userId, action, target.slice(0, 2048), ipAddress, Date.now());
    auditIds.getStore()?.push(id);
  } catch {
    // Non-fatal audit logging error
  }
}

export function canAccessCodex(user: Pick<AuthUser, 'username' | 'role'>): boolean {
  return user.role === 'admin' && Boolean(config.codex.owner) && user.username === config.codex.owner;
}

export function authenticateSessionToken(rawToken: string | undefined): AuthUser | null {
  if (!rawToken || rawToken.length < 16) return null;
  const db = getDb();
  const tokenHash = hashToken(rawToken);
  const now = Date.now();

  const row = db
    .prepare(
      `SELECT s.id as session_id, s.expires_at, u.id as user_id, u.username, u.role, u.is_active,
              u.allow_chat, u.allow_chat_rest, u.allow_rest, u.allow_db, u.allow_ssh
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(tokenHash) as
    | {
        session_id: string;
        expires_at: number;
        user_id: string;
        username: string;
        role: 'admin' | 'viewer';
        is_active: number;
        allow_chat: number;
        allow_chat_rest: number;
        allow_rest: number;
        allow_db: number;
        allow_ssh: number;
      }
    | undefined;

  if (!row) return null;
  if (row.expires_at <= now || row.is_active !== 1) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(row.session_id);
    return null;
  }

  return {
    id: row.user_id,
    username: row.username,
    role: row.role,
    sessionId: row.session_id,
    permissions:
      row.role === 'admin'
        ? { chat: true, chatRest: true, rest: true, db: true, ssh: true }
        : {
            chat: row.allow_chat !== 0,
            chatRest: row.allow_chat_rest === 1,
            rest: row.allow_rest === 1,
            db: row.allow_db === 1,
            ssh: row.allow_ssh === 1,
          },
  };
}

export function isValidOrigin(req: FastifyRequest): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // Same-origin or non-browser client without Origin header
  const host = req.headers.host;
  if (!host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host === host;
  } catch {
    return false;
  }
}

export async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    if (!isValidOrigin(req)) {
      reply.code(403).send({ error: 'Invalid request origin' });
      return;
    }
  }

  const rawToken = req.cookies[SESSION_COOKIE_NAME];
  const user = authenticateSessionToken(rawToken);
  if (!user) {
    reply.code(401).send({ error: 'Authentication required' });
    return;
  }
  req.authUser = user;
}

export async function requireAdmin(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireAuth(req, reply);
  if (reply.sent) return;
  if (req.authUser?.role !== 'admin') {
    reply.code(403).send({ error: 'Admin privileges required' });
    return;
  }
}

function requireToolPermission(tool: keyof ToolPermissions) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await requireAuth(req, reply);
    if (reply.sent) return;
    if (!req.authUser?.permissions[tool]) {
      reply.code(403).send({ error: `Access denied: ${tool.toUpperCase()} permission is required` });
      return;
    }
  };
}

export const requireChatAccess = requireToolPermission('chat');
export const requireChatRestAccess = requireToolPermission('chatRest');
export const requireRestAccess = requireToolPermission('rest');
export const requireDbAccess = requireToolPermission('db');
export const requireSshAccess = requireToolPermission('ssh');

export async function requireAnyChatAccess(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireAuth(req, reply);
  if (reply.sent) return;
  if (!req.authUser?.permissions.chat && !req.authUser?.permissions.chatRest) {
    reply.code(403).send({ error: 'Access denied: CHAT or CHAT_REST permission is required' });
    return;
  }
}

export async function requireCodexOwner(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireAdmin(req, reply);
  if (reply.sent) return;
  if (!req.authUser || !canAccessCodex(req.authUser)) {
    reply.code(403).send({ error: 'Codex is restricted to the configured CODEX_OWNER account' });
    return;
  }
}

export function setSessionCookie(reply: FastifyReply, rawToken: string): void {
  reply.setCookie(SESSION_COOKIE_NAME, rawToken, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: Math.floor(config.sessionTtlMs / 1000),
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE_NAME, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
  });
}

export function parseCookieHeader(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return undefined;
}
