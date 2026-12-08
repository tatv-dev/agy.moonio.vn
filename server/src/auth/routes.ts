import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { config } from '../config.js';
import { generateToken, hashPassword, hashToken, verifyPassword } from './crypto.js';
import {
  clearSessionCookie,
  logAudit,
  requireAdmin,
  requireAuth,
  SESSION_COOKIE_NAME,
  setSessionCookie,
  authenticateSessionToken,
  canAccessInstance,
} from './session.js';

const LoginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256),
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(8).max(256),
});

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_DURATION_MS = 15 * 60 * 1000;

export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/auth/me', async (req) => {
    const db = getDb();
    const countRow = db.prepare('SELECT count(*) as cnt FROM users').get() as { cnt: number };
    const rawToken = req.cookies[SESSION_COOKIE_NAME];
    const user = authenticateSessionToken(rawToken);
    return {
      authenticated: Boolean(user),
      hasUsers: countRow.cnt > 0,
      user: user ? { id: user.id, username: user.username, role: user.role } : null,
    };
  });

  app.post(
    '/api/auth/login',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
        },
      },
    },
    async (req, reply) => {
      const parsed = LoginSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Username and password are required' });
      }

      const { username, password } = parsed.data;
      const db = getDb();
      const now = Date.now();
      const ip = req.ip;

      const user = db
        .prepare(
          'SELECT id, username, password_hash, role, is_active, failed_attempts, locked_until FROM users WHERE username = ?',
        )
        .get(username) as
        | {
            id: string;
            username: string;
            password_hash: string;
            role: 'admin' | 'viewer';
            is_active: number;
            failed_attempts: number;
            locked_until: number | null;
          }
        | undefined;

      if (!user || user.is_active !== 1 || !canAccessInstance(user.username, user.role)) {
        logAudit(null, 'auth.login_failed', `username=${username}`, ip);
        return reply.code(401).send({ error: 'Invalid username or password' });
      }

      if (user.locked_until && user.locked_until > now) {
        const waitSec = Math.ceil((user.locked_until - now) / 1000);
        return reply
          .code(429)
          .send({ error: `Account temporarily locked. Try again in ${waitSec}s.` });
      }

      const valid = verifyPassword(password, user.password_hash);
      if (!valid) {
        const nextAttempts = user.failed_attempts + 1;
        const lockedUntil = nextAttempts >= MAX_FAILED_ATTEMPTS ? now + LOCK_DURATION_MS : null;
        db.prepare(
          'UPDATE users SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?',
        ).run(nextAttempts, lockedUntil, now, user.id);

        logAudit(user.id, 'auth.login_failed', `attempts=${nextAttempts}`, ip);
        return reply.code(401).send({ error: 'Invalid username or password' });
      }

      // Reset failed attempts & purge expired sessions
      db.prepare(
        'UPDATE users SET failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?',
      ).run(now, user.id);
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);

      const rawToken = generateToken(32);
      const tokenHash = hashToken(rawToken);
      const sessionId = crypto.randomUUID();
      const expiresAt = now + config.sessionTtlMs;

      db.prepare(
        'INSERT INTO sessions (id, user_id, token_hash, ip_address, user_agent, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(
        sessionId,
        user.id,
        tokenHash,
        ip,
        String(req.headers['user-agent'] ?? '').slice(0, 256),
        expiresAt,
        now,
      );

      setSessionCookie(reply, rawToken);
      logAudit(user.id, 'auth.login_success', user.username, ip);

      return {
        user: {
          id: user.id,
          username: user.username,
          role: user.role,
        },
      };
    },
  );

  app.post('/api/auth/logout', { preHandler: requireAuth }, async (req, reply) => {
    const db = getDb();
    if (req.authUser) {
      db.prepare('DELETE FROM sessions WHERE id = ?').run(req.authUser.sessionId);
      logAudit(req.authUser.id, 'auth.logout', req.authUser.username, req.ip);
    }
    clearSessionCookie(reply);
    return { ok: true };
  });

  app.post('/api/auth/change-password', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = ChangePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'New password must be at least 8 characters' });
    }
    const { currentPassword, newPassword } = parsed.data;
    const db = getDb();
    const userRow = db
      .prepare('SELECT id, password_hash FROM users WHERE id = ?')
      .get(req.authUser!.id) as { id: string; password_hash: string } | undefined;

    if (!userRow || !verifyPassword(currentPassword, userRow.password_hash)) {
      return reply.code(401).send({ error: 'Current password is incorrect' });
    }

    const now = Date.now();
    const newHash = hashPassword(newPassword);
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      newHash,
      now,
      userRow.id,
    );
    // Revoke other sessions
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(
      userRow.id,
      req.authUser!.sessionId,
    );

    logAudit(userRow.id, 'auth.password_changed', req.authUser!.username, req.ip);
    return { ok: true };
  });

  app.get('/api/auth/audit-logs', { preHandler: requireAdmin }, async () => {
    const db = getDb();
    const logs = db
      .prepare(
        `SELECT a.id, a.user_id, u.username, a.action, a.target, a.ip_address, a.created_at
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.user_id
         ORDER BY a.created_at DESC
         LIMIT 100`,
      )
      .all();
    return { logs };
  });
}
