import { resolveProfile } from '../codex/profiles.js';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { orchestrationSchema } from '../orchestration/turn.js';
import { config } from '../config.js';
import { generateToken, hashPassword, hashToken, verifyPassword } from './crypto.js';
import {
  clearSessionCookie,
  registerAuditHooks,
  logAudit,
  requireAdmin,
  requireAuth,
  SESSION_COOKIE_NAME,
  setSessionCookie,
  authenticateSessionToken,
} from './session.js';
import { listUserAllowedPaths, listUserProjectIds, setUserAllowedPaths, setUserProjectIds } from '../projects/access.js';
import { PathAccessError } from '../projects/fs-safe.js';
import { agyProfileExists } from '../antigravity/agy-profiles.js';

const ToolPermissionsSchema = z.object({
  chat: z.boolean().default(true),
  chatRest: z.boolean().default(false),
  rest: z.boolean().default(false),
  db: z.boolean().default(false),
  ssh: z.boolean().default(false),
});

const CreateUserSchema = z.object({
  username: z.string().trim().min(2).max(64).regex(/^[a-zA-Z0-9._-]+$/, 'Username may only contain letters, numbers, ".", "_", and "-"'),
  password: z.string().min(8).max(256),
  role: z.enum(['admin', 'viewer']).default('viewer'),
  projectIds: z.array(z.string().trim().min(1).max(128)).max(200).optional().default([]),
  allowedPaths: z.array(z.string().trim().min(1).max(1024)).max(200).optional().default([]),
  agyProfileId: z.string().trim().min(1).max(64).nullable().optional().default(null),
  permissions: ToolPermissionsSchema.optional().default({ chat: true, chatRest: false, rest: false, db: false, ssh: false }),
});

const UpdateUserSchema = z.object({
  role: z.enum(['admin', 'viewer']).optional(),
  isActive: z.boolean().optional(),
  password: z.string().min(8).max(256).optional(),
  projectIds: z.array(z.string().trim().min(1).max(128)).max(200).optional(),
  allowedPaths: z.array(z.string().trim().min(1).max(1024)).max(200).optional(),
  agyProfileId: z.string().trim().min(1).max(64).nullable().optional(),
  permissions: ToolPermissionsSchema.optional(),
});

const LoginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256),
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(8).max(256),
});

const DefaultModelSchema = z.object({
  provider: z.enum(['acp', 'codex', 'external', 'local', 'opencode']),
  modelId: z.string().trim().min(1).max(256),
  reasoningId: z.string().trim().min(1).max(256).nullable().optional(),
  label: z.string().trim().min(1).max(160).optional(),
}).nullable();

const AutoCompactSchema = z.object({
  enabled: z.boolean(),
  threshold: z.number().int().min(50).max(95),
});

const OrchestrationPrefSchema = z.object({
  enabled: z.boolean(),
  config: orchestrationSchema.nullable(),
});

const UpdatePreferencesSchema = z.object({
  defaultModel: DefaultModelSchema.optional(),
  autoCompact: AutoCompactSchema.optional(),
  orchestrationPref: OrchestrationPrefSchema.optional(),
}).refine((v) => v.defaultModel !== undefined || v.autoCompact !== undefined || v.orchestrationPref !== undefined, {
  message: 'At least one preference must be provided',
});

function readUserDefaultModel(userId: string) {
  const row = getDb()
    .prepare('SELECT default_model_json FROM users WHERE id = ?')
    .get(userId) as { default_model_json?: string | null } | undefined;
  if (!row?.default_model_json) return null;
  try {
    const parsed = DefaultModelSchema.safeParse(JSON.parse(row.default_model_json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function readUserAutoCompact(userId: string): { enabled: boolean; threshold: number } {
  const row = getDb()
    .prepare('SELECT auto_compact_enabled, auto_compact_threshold FROM users WHERE id = ?')
    .get(userId) as { auto_compact_enabled?: number | null; auto_compact_threshold?: number | null } | undefined;
  const enabled = row?.auto_compact_enabled === undefined || row?.auto_compact_enabled === null
    ? true
    : Number(row.auto_compact_enabled) !== 0;
  const rawThreshold = Number(row?.auto_compact_threshold ?? 85);
  const threshold = Number.isFinite(rawThreshold)
    ? Math.max(50, Math.min(95, Math.round(rawThreshold)))
    : 85;
  return { enabled, threshold };
}

function readUserOrchestrationPref(userId: string): z.infer<typeof OrchestrationPrefSchema> | null {
  const row = getDb()
    .prepare('SELECT orchestration_pref_json FROM users WHERE id = ?')
    .get(userId) as { orchestration_pref_json?: string | null } | undefined;
  if (!row?.orchestration_pref_json) return null;
  try {
    const parsed = OrchestrationPrefSchema.safeParse(JSON.parse(row.orchestration_pref_json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_DURATION_MS = 15 * 60 * 1000;

export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  registerAuditHooks(app);
  app.get('/api/auth/me', async (req) => {
    const db = getDb();
    const countRow = db.prepare('SELECT count(*) as cnt FROM users').get() as { cnt: number };
    const rawToken = req.cookies[SESSION_COOKIE_NAME];
    const user = authenticateSessionToken(rawToken);
    return {
      authenticated: Boolean(user),
      hasUsers: countRow.cnt > 0,
      user: user
        ? {
            id: user.id,
            username: user.username,
            role: user.role,
            permissions: user.permissions,
            defaultModel: readUserDefaultModel(user.id),
            autoCompact: readUserAutoCompact(user.id),
            orchestrationPref: readUserOrchestrationPref(user.id),
          }
        : null,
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
          'SELECT id, username, password_hash, role, is_active, allow_chat, allow_chat_rest, allow_rest, allow_db, allow_ssh, failed_attempts, locked_until FROM users WHERE username = ?',
        )
        .get(username) as
        | {
            id: string;
            username: string;
            password_hash: string;
            role: 'admin' | 'viewer';
            is_active: number;
            allow_chat: number;
            allow_chat_rest: number;
            allow_rest: number;
            allow_db: number;
            allow_ssh: number;
            failed_attempts: number;
            locked_until: number | null;
          }
        | undefined;

      if (!user || user.is_active !== 1) {
        logAudit(null, 'auth.login_failed', `username=${username}`, ip);
        return reply.code(401).send({ error: 'Invalid username or password' });
      }

      if (user.locked_until && user.locked_until > now) {
        logAudit(user.id, 'auth.login_locked', 'Account temporarily locked', ip);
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
          permissions:
            user.role === 'admin'
              ? { chat: true, chatRest: true, rest: true, db: true, ssh: true }
              : {
                  chat: user.allow_chat !== 0,
                  chatRest: user.allow_chat_rest === 1,
                  rest: user.allow_rest === 1,
                  db: user.allow_db === 1,
                  ssh: user.allow_ssh === 1,
                },
          defaultModel: readUserDefaultModel(user.id),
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

  app.get('/api/auth/preferences', { preHandler: requireAuth }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      defaultModel: readUserDefaultModel(req.authUser!.id),
      autoCompact: readUserAutoCompact(req.authUser!.id),
      orchestrationPref: readUserOrchestrationPref(req.authUser!.id),
    };
  });

  app.put('/api/auth/preferences', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = UpdatePreferencesSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid preferences payload' });
    }
    const { defaultModel, autoCompact, orchestrationPref } = parsed.data;
    if (defaultModel?.provider === 'codex' && !resolveProfile(req.authUser!)) {
      return reply.code(403).send({ error: 'Codex profile access denied' });
    }
    const db = getDb();
    const now = Date.now();
    if (defaultModel !== undefined) {
      db.prepare('UPDATE users SET default_model_json = ?, updated_at = ? WHERE id = ?')
        .run(defaultModel ? JSON.stringify(defaultModel) : null, now, req.authUser!.id);
    }
    if (autoCompact !== undefined) {
      db.prepare('UPDATE users SET auto_compact_enabled = ?, auto_compact_threshold = ?, updated_at = ? WHERE id = ?')
        .run(autoCompact.enabled ? 1 : 0, autoCompact.threshold, now, req.authUser!.id);
    }
    if (orchestrationPref !== undefined) {
      db.prepare('UPDATE users SET orchestration_pref_json = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(orchestrationPref), now, req.authUser!.id);
    }
    const auditTarget = defaultModel !== undefined
      ? (defaultModel ? `${defaultModel.provider}:${defaultModel.modelId}` : 'default')
      : autoCompact !== undefined
        ? `autoCompact:${autoCompact.enabled ? autoCompact.threshold : 'off'}`
        : `orchestration:${orchestrationPref!.enabled ? orchestrationPref!.config?.mode ?? 'on' : 'off'}`;
    logAudit(req.authUser!.id, 'auth.preferences_update', auditTarget, req.ip);
    return {
      defaultModel: readUserDefaultModel(req.authUser!.id),
      autoCompact: readUserAutoCompact(req.authUser!.id),
      orchestrationPref: readUserOrchestrationPref(req.authUser!.id),
    };
  });

  app.get('/api/auth/audit-logs', { preHandler: requireAdmin }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const timestamp = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
    const parsed = z.object({
      page: z.coerce.number().int().min(1).max(1_000_000_000).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(25),
      action: z.string().trim().max(120).optional(),
      q: z.string().trim().max(200).optional(),
      from: timestamp.optional(), to: timestamp.optional(),
    }).safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid audit filters.' });
    const { page, pageSize, q, action, from, to } = parsed.data;
    if (from !== undefined && to !== undefined && from > to) return reply.code(400).send({ error: 'Invalid date range.' });
    const db = getDb();
    const conditions: string[] = [];
    const params: (string | number)[] = [];
    if (action) { conditions.push('action = ?'); params.push(action); }
    if (from !== undefined) { conditions.push('created_at >= ?'); params.push(from); }
    if (to !== undefined) { conditions.push('created_at <= ?'); params.push(to); }
    if (q) {
      const fields = ["COALESCE(actor, 'Anonymous')", 'action', 'target', 'ip_address', 'method', 'route', 'status_code'];
      conditions.push('(' + fields.map(field => `instr(lower(${field}), lower(?)) > 0`).join(' OR ') + ')');
      params.push(...fields.map(() => q));
    }
    const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
    const total = db.prepare(`SELECT count(*) FROM audit_logs${where}`).pluck().get(...params) as number;
    const current = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
    const logs = db.prepare(`SELECT id, user_id, actor AS username, action, target, ip_address, created_at,
      method, route, status_code, duration_ms FROM audit_logs${where}
      ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`).all(...params, pageSize, (current - 1) * pageSize);
    const actions = db.prepare('SELECT DISTINCT action FROM audit_logs ORDER BY action').pluck().all();
    return { logs, total, page: current, pageSize, actions };
  });

  app.get('/api/admin/users', { preHandler: requireAdmin }, async () => {
    const db = getDb();
    const rows = db
      .prepare(
        'SELECT id, username, role, is_active, allow_chat, allow_chat_rest, allow_rest, allow_db, allow_ssh, agy_profile_id, created_at, updated_at FROM users ORDER BY created_at ASC',
      )
      .all() as Array<{
        id: string;
        username: string;
        role: 'admin' | 'viewer';
        is_active: number;
        allow_chat: number;
        allow_chat_rest: number;
        allow_rest: number;
        allow_db: number;
        allow_ssh: number;
        agy_profile_id: string | null;
        created_at: number;
        updated_at: number;
      }>;
    return {
      codexOwnerRestricted: Boolean(config.codex.owner),
      codexUserIds: config.codex.bin && config.codex.owner
        ? getDb().prepare('SELECT DISTINCT user_id FROM codex_grants').pluck().all() : [],
      codexOwner: config.codex.bin ? config.codex.owner || null : null,
      users: rows.map((u) => ({
        id: u.id,
        username: u.username,
        role: u.role,
        isActive: u.is_active === 1,
        agyProfileId: u.agy_profile_id,
        permissions:
          u.role === 'admin'
            ? { chat: true, chatRest: true, rest: true, db: true, ssh: true }
            : {
                chat: u.allow_chat !== 0,
                chatRest: u.allow_chat_rest === 1,
                rest: u.allow_rest === 1,
                db: u.allow_db === 1,
                ssh: u.allow_ssh === 1,
              },
        projectIds: u.role === 'admin' ? [] : listUserProjectIds(u.id),
        allowedPaths: u.role === 'admin' ? [] : listUserAllowedPaths(u.id),
        createdAt: u.created_at,
        updatedAt: u.updated_at,
      })),
    };
  });

  app.post('/api/admin/users', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = CreateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message || 'Invalid user payload';
      return reply.code(400).send({ error: msg });
    }
    const { username, password, role, projectIds, allowedPaths, agyProfileId, permissions } = parsed.data;
    if (agyProfileId && !agyProfileExists(agyProfileId)) {
      return reply.code(400).send({ error: 'Selected AGY profile does not exist' });
    }
    const db = getDb();
    const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existing) {
      return reply.code(409).send({ error: 'Username already exists' });
    }

    const id = crypto.randomUUID();
    const now = Date.now();
    const passwordHash = hashPassword(password);
    const effectivePerms = role === 'admin' ? { chat: true, chatRest: true, rest: true, db: true, ssh: true } : permissions;
    let assigned: string[] = [];
    let assignedPaths: string[] = [];
    try {
      db.prepare(
        'INSERT INTO users (id, username, password_hash, role, is_active, allow_chat, allow_chat_rest, allow_rest, allow_db, allow_ssh, agy_profile_id, failed_attempts, locked_until, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)',
      ).run(
        id,
        username,
        passwordHash,
        role,
        effectivePerms.chat ? 1 : 0,
        effectivePerms.chatRest ? 1 : 0,
        effectivePerms.rest ? 1 : 0,
        effectivePerms.db ? 1 : 0,
        effectivePerms.ssh ? 1 : 0,
        agyProfileId ?? null,
        now,
        now,
      );
      if (role !== 'admin') {
        assigned = setUserProjectIds(id, projectIds);
        assignedPaths = setUserAllowedPaths(id, allowedPaths);
      }
    } catch (err) {
      db.prepare('DELETE FROM users WHERE id = ?').run(id);
      if (err instanceof PathAccessError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
    logAudit(req.authUser!.id, 'auth.user_create', `${username} (${role}, permissions=${Object.keys(effectivePerms).filter(key => effectivePerms[key as keyof typeof effectivePerms]).join(',') || 'none'}, paths=${assignedPaths.length}, projects=${assigned.length})`, req.ip);

    return reply.code(201).send({
      user: {
        id,
        username,
        role,
        isActive: true,
        agyProfileId: agyProfileId ?? null,
        permissions: effectivePerms,
        projectIds: assigned,
        allowedPaths: assignedPaths,
        createdAt: now,
        updatedAt: now,
      },
    });
  });

  app.put('/api/admin/users/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = UpdateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message || 'Invalid update payload';
      return reply.code(400).send({ error: msg });
    }

    const db = getDb();
    const target = db
      .prepare('SELECT id, username, role, is_active, allow_chat, allow_chat_rest, allow_rest, allow_db, allow_ssh, agy_profile_id, created_at FROM users WHERE id = ?')
      .get(id) as
      | {
          id: string;
          username: string;
          role: 'admin' | 'viewer';
          is_active: number;
          allow_chat: number;
          allow_chat_rest: number;
          allow_rest: number;
          allow_db: number;
          allow_ssh: number;
          agy_profile_id: string | null;
          created_at: number;
        }
      | undefined;
    if (!target) return reply.code(404).send({ error: 'User not found' });

    const isSelf = req.authUser!.id === id;
    const nextRole = parsed.data.role ?? target.role;
    if (target.role === 'admin' && nextRole !== target.role) {
      return reply.code(403).send({ error: 'Administrator roles cannot be changed here.' });
    }
    if (parsed.data.password && (target.role === 'admin' || nextRole === 'admin')) {
      return reply.code(403).send({ error: 'Administrators must change their own password using their current password.' });
    }
    const nextActive = parsed.data.isActive !== undefined ? parsed.data.isActive : target.is_active === 1;
    const nextAgyProfileId = parsed.data.agyProfileId !== undefined ? parsed.data.agyProfileId : target.agy_profile_id;
    const nextPerms =
      nextRole === 'admin'
        ? { chat: true, chatRest: true, rest: true, db: true, ssh: true }
        : parsed.data.permissions ?? {
            chat: target.allow_chat !== 0,
            chatRest: target.allow_chat_rest === 1,
            rest: target.allow_rest === 1,
            db: target.allow_db === 1,
            ssh: target.allow_ssh === 1,
          };
    if (nextAgyProfileId && !agyProfileExists(nextAgyProfileId)) {
      return reply.code(400).send({ error: 'Selected AGY profile does not exist' });
    }
    if (isSelf && (!nextActive || nextRole !== 'admin')) {
      return reply.code(400).send({ error: 'You cannot demote or deactivate your own admin account' });
    }

    const now = Date.now();
    if (parsed.data.password) {
      const newHash = hashPassword(parsed.data.password);
      db.prepare('UPDATE users SET role = ?, is_active = ?, allow_chat = ?, allow_chat_rest = ?, allow_rest = ?, allow_db = ?, allow_ssh = ?, agy_profile_id = ?, password_hash = ?, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?')
        .run(nextRole, nextActive ? 1 : 0, nextPerms.chat ? 1 : 0, nextPerms.chatRest ? 1 : 0, nextPerms.rest ? 1 : 0, nextPerms.db ? 1 : 0, nextPerms.ssh ? 1 : 0, nextAgyProfileId ?? null, newHash, now, id);
      if (!isSelf) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    } else {
      db.prepare('UPDATE users SET role = ?, is_active = ?, allow_chat = ?, allow_chat_rest = ?, allow_rest = ?, allow_db = ?, allow_ssh = ?, agy_profile_id = ?, updated_at = ? WHERE id = ?')
        .run(nextRole, nextActive ? 1 : 0, nextPerms.chat ? 1 : 0, nextPerms.chatRest ? 1 : 0, nextPerms.rest ? 1 : 0, nextPerms.db ? 1 : 0, nextPerms.ssh ? 1 : 0, nextAgyProfileId ?? null, now, id);
      if (!nextActive) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    }

    let assigned: string[];
    let assignedPaths: string[];
    try {
      assigned = nextRole === 'admin'
        ? (setUserProjectIds(id, []), [])
        : parsed.data.projectIds !== undefined
          ? setUserProjectIds(id, parsed.data.projectIds)
          : listUserProjectIds(id);
      assignedPaths = nextRole === 'admin'
        ? (setUserAllowedPaths(id, []), [])
        : parsed.data.allowedPaths !== undefined
          ? setUserAllowedPaths(id, parsed.data.allowedPaths)
          : listUserAllowedPaths(id);
    } catch (err) {
      if (err instanceof PathAccessError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      throw err;
    }

    const previous = { chat: !!target.allow_chat, chatRest: !!target.allow_chat_rest, rest: !!target.allow_rest, db: !!target.allow_db, ssh: !!target.allow_ssh };
    const changes = (Object.keys(previous) as (keyof typeof previous)[])
      .filter(key => previous[key] !== nextPerms[key]).map(key => `${nextPerms[key] ? '+' : '-'}${key}`);
    if (parsed.data.password) changes.push('password reset');
    if (target.role !== nextRole) changes.push(`${target.role} -> ${nextRole}`);
    if (nextAgyProfileId !== target.agy_profile_id) changes.push('AGY profile changed');
    logAudit(req.authUser!.id, 'auth.user_update', `${target.username} (${nextRole}, active=${nextActive}, paths=${assignedPaths.length}, projects=${assigned.length}) ${changes.join(', ')}`.trim(), req.ip);

    return {
      user: {
        id: target.id,
        username: target.username,
        role: nextRole,
        isActive: nextActive,
        agyProfileId: nextAgyProfileId ?? null,
        permissions: nextPerms,
        projectIds: assigned,
        allowedPaths: assignedPaths,
        createdAt: target.created_at,
        updatedAt: now,
      },
    };
  });

  app.delete('/api/admin/users/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (req.authUser!.id === id) {
      return reply.code(400).send({ error: 'You cannot delete your own account' });
    }
    const db = getDb();
    const target = db.prepare('SELECT username, role FROM users WHERE id = ?').get(id) as { username: string; role: string } | undefined;
    if (!target) return reply.code(404).send({ error: 'User not found' });
    if (target.role === 'admin') return reply.code(400).send({ error: 'Administrator accounts cannot be deleted' });

    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    logAudit(req.authUser!.id, 'auth.user_delete', target.username, req.ip);
    return { ok: true };
  });
}
