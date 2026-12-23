import type { FastifyInstance } from 'fastify';
import { requireCodexOwner } from '../auth/session.js';
import { accountState, cancelLogin, disconnect, listCodexModels, startLogin } from './provider.js';

export function registerCodexRoutes(app: FastifyInstance) {
  const options = { preHandler: requireCodexOwner, config: { rateLimit: { max: 40, timeWindow: '1 minute' } } };
  app.get('/api/codex/account', options, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    try { return await accountState(req.authUser!.sessionId); }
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
    try { return await startLogin(req.authUser!.sessionId); }
    catch { return reply.code(409).send({ error: 'Could not start device sign-in. Check Codex CLI, device-code settings and any active Codex session.' }); }
  });
  app.delete('/api/codex/login', options, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    try { await cancelLogin(req.authUser!.sessionId); return { ok: true }; }
    catch { return reply.code(503).send({ error: 'Could not cancel device sign-in.' }); }
  });
  app.delete('/api/codex/account', options, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    try { await disconnect(); return { ok: true }; }
    catch { return reply.code(409).send({ error: 'Could not disconnect Codex. Stop any active turn or sign-in first.' }); }
  });
  app.get('/api/codex/models', options, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    try { return await listCodexModels(); }
    catch { return { connected: false, models: [] }; }
  });
}
