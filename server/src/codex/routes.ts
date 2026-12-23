import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { z } from 'zod';
import { canAccessCodex, logAudit, requireAuth, requireCodexOwner } from '../auth/session.js';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { availableProfiles, resolveProfile } from './profiles.js';
import { codexFor, revokeCodexSessions } from './provider.js';

const nameSchema = z.string().trim().min(1).max(64);
const updateSchema = z.object({ name: nameSchema.optional(), isDefault: z.literal(true).optional(), userIds: z.array(z.string().min(1).max(128)).max(500).optional() }).strict();

export function registerCodexRoutes(app: FastifyInstance) {
  const options = { preHandler: requireCodexOwner, config: { rateLimit: { max: 40, timeWindow: '1 minute' } } };
  const access = { preHandler: requireAuth, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  app.get('/api/codex/profiles', access, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = req.authUser!;
    const canManage = canAccessCodex(user);
    const profiles = await Promise.all(availableProfiles(user).map(async p => {
      const connected = Boolean(await codexFor(p.id).connectedKey().catch(() => null));
      const userIds = canManage ? getDb().prepare('SELECT user_id FROM codex_grants WHERE profile_id = ?').pluck().all(p.id) : undefined;
      return { id: p.id, name: p.name, isDefault: Boolean(p.is_default), connected, userIds };
    }));
    return { canManage, profiles: profiles.filter(p => canManage || resolveProfile(user, p.id)) };
  });
  app.post('/api/codex/profiles', options, async (req, reply) => {
    const parsed = z.object({ name: nameSchema }).strict().safeParse(req.body);
    if (!parsed.success || !config.codex.bin) return reply.code(400).send({ error: 'A profile name and configured CLI are required.' });
    if (availableProfiles(req.authUser!).length >= 16) return reply.code(409).send({ error: 'Maximum 16 Codex profiles.' });
    const id = crypto.randomUUID();
    if (!getDb().prepare('INSERT OR IGNORE INTO codex_profiles (id, name) VALUES (?, ?)').run(id, parsed.data.name).changes) {
      return reply.code(409).send({ error: 'That profile name is already in use.' });
    }
    logAudit(req.authUser!.id, 'codex.profile_create', id, req.ip);
    return { id };
  });
  app.patch('/api/codex/profiles/:id', options, async (req, reply) => {
    const id = resolveProfile(req.authUser!, (req.params as { id: string }).id);
    if (!id) return reply.code(404).send({ error: 'Unknown profile.' });
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid profile settings.' });
    const { name, isDefault, userIds } = parsed.data;
    const db = getDb();
    if (name && db.prepare('SELECT 1 FROM codex_profiles WHERE name = ? AND id != ?').get(name, id)) return reply.code(409).send({ error: 'That profile name is already in use.' });
    if (userIds?.length && !db.prepare('SELECT 1 FROM codex_profiles WHERE id = ? AND account_key IS NOT NULL').get(id)) return reply.code(409).send({ error: 'Connect this profile before granting access.' });
    if (userIds?.some(uid => !db.prepare('SELECT 1 FROM users WHERE id = ?').get(uid))) return reply.code(400).send({ error: 'Unknown user.' });
    db.transaction(() => {
      if (name) db.prepare('UPDATE codex_profiles SET name = ? WHERE id = ?').run(name, id);
      if (isDefault) {
        db.prepare('UPDATE codex_profiles SET is_default = 0 WHERE is_default = 1').run();
        db.prepare('UPDATE codex_profiles SET is_default = 1 WHERE id = ?').run(id);
      }
      if (userIds) {
        db.prepare('DELETE FROM codex_grants WHERE profile_id = ?').run(id);
        const grant = db.prepare('INSERT INTO codex_grants(profile_id, user_id) VALUES (?, ?)');
        for (const uid of new Set(userIds)) grant.run(id, uid);
      }
    })();
    if (userIds) revokeCodexSessions(id);
    logAudit(req.authUser!.id, 'codex.profile_update', id, req.ip);
    return { ok: true };
  });
  const timer = setInterval(() => {
    if (!config.codex.bin) return;
    const ids = getDb().prepare('SELECT id FROM codex_profiles WHERE account_key IS NOT NULL').pluck().all() as string[];
    for (const id of ids) void codexFor(id).getCodexQuota().catch(() => {});
  }, 5 * 60_000);
  timer.unref();
  app.addHook('onClose', async () => { clearInterval(timer); });

  app.get('/api/codex/account', options, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const id = resolveProfile(req.authUser!, (req.query as { profileId?: string }).profileId);
    if (!id) return reply.code(403).send({ error: 'Codex profile access denied.' });
    const provider = codexFor(id);
    try { return await provider.accountState(req.authUser!.sessionId); }
    catch (err) {
      const detail = err instanceof Error ? err.message.slice(0, 240) : '';
      console.error('[codex] /api/codex/account failed:', detail);
      return reply.code(503).send({
        error: detail && !detail.includes('token') && !detail.includes('auth')
          ? `Codex is unavailable: ${detail}`
          : 'Codex is unavailable. Check the configured CLI on the server.',
      });
    }
  });
  app.post('/api/codex/login', options, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const id = resolveProfile(req.authUser!, (req.query as { profileId?: string }).profileId);
    if (!id) return reply.code(403).send({ error: 'Codex profile access denied.' });
    const provider = codexFor(id);
    try { return await provider.startLogin(req.authUser!.sessionId); }
    catch { return reply.code(409).send({ error: 'Could not start device sign-in. Check Codex CLI, device-code settings and any active Codex session.' }); }
  });
  app.delete('/api/codex/login', options, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const id = resolveProfile(req.authUser!, (req.query as { profileId?: string }).profileId);
    if (!id) return reply.code(403).send({ error: 'Codex profile access denied.' });
    const provider = codexFor(id);
    try { await provider.cancelLogin(req.authUser!.sessionId); return { ok: true }; }
    catch { return reply.code(503).send({ error: 'Could not cancel device sign-in.' }); }
  });
  app.delete('/api/codex/account', options, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const id = resolveProfile(req.authUser!, (req.query as { profileId?: string }).profileId);
    if (!id) return reply.code(403).send({ error: 'Codex profile access denied.' });
    const provider = codexFor(id);
    try { await provider.disconnect(); return { ok: true }; }
    catch { return reply.code(409).send({ error: 'Could not disconnect Codex. Stop any active turn or sign-in first.' }); }
  });
  app.get('/api/codex/models', access, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const id = resolveProfile(req.authUser!, (req.query as { profileId?: string }).profileId);
    if (!id) return reply.code(403).send({ error: 'Codex profile access denied.' });
    const provider = codexFor(id);
    try {
      const result = await provider.listCodexModels();
      if (!resolveProfile(req.authUser!, id)) return reply.code(403).send({ error: 'Codex profile access denied.' });
      return result;
    }
    catch { return { connected: false, models: [] }; }
  });
  app.get('/api/codex/quota', access, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const id = resolveProfile(req.authUser!, (req.query as { profileId?: string }).profileId);
    if (!id) return reply.code(403).send({ error: 'Codex profile access denied.' });
    const provider = codexFor(id);
    const { refresh } = req.query as { refresh?: string };
    const force = refresh === '1' || refresh === 'true';
    try {
      const result = await provider.getCodexQuota(force);
      if (!resolveProfile(req.authUser!, id)) return reply.code(403).send({ error: 'Codex profile access denied.' });
      return result;
    }
    catch (err) {
      console.error('[codex] /api/codex/quota failed:', err instanceof Error ? err.message : err);
      return reply.code(503).send({ error: 'Could not read Codex quota.' });
    }
  });
}
