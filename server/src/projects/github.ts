import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { requireAdmin } from '../auth/session.js';

const prefix = '/api/github';
const callbackPath = `${prefix}/callback`;
const callbackQuery = z.object({ code: z.string().min(1).max(512), state: z.string().length(43) });
const id = z.number().int().positive().safe();
const repoSchema = z.object({ id, full_name: z.string().regex(/^[\w-]+\/[\w.-]+$/), private: z.boolean() });
const tokenSchema = z.object({ access_token: z.string().regex(/^[A-Za-z0-9_]+$/).max(1024), expires_in: z.number().positive().optional() });

type Connection = { token: string; login: string; expires: number };
type Pending = { state: string; verifier: string; expires: number; exchanging?: boolean };

function callbackUrl() {
  try {
    const url = new URL(config.github.callbackUrl);
    if (url.pathname !== callbackPath || url.username || url.password || url.search || url.hash) return;
    if (url.protocol === 'https:' || (!config.isProd && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) return url.href;
  } catch { /* Integration is optional. */ }
}

async function githubJson(url: string, options: RequestInit) {
  const res = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(12_000) });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error('GitHub request failed');
  }
  return res.json() as Promise<unknown>;
}

function api(token: string, endpoint: string) {
  return githubJson(`https://api.github.com${endpoint}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'AGY-Control', 'X-GitHub-Api-Version': '2022-11-28' },
  });
}

async function listRepos(token: string) {
  const repoMap = new Map<number, z.infer<typeof repoSchema>>();
  const installations: number[] = [];
  for (let page = 1; ; page++) {
    const { installations: batch } = z.object({ installations: z.array(z.object({ id })) }).parse(
      await api(token, `/user/installations?per_page=100&page=${page}`),
    );
    installations.push(...batch.map(item => item.id));
    if (batch.length < 100) break;
    if (page === 10) throw new Error('Too many GitHub installations');
  }
  for (const installation of installations) {
    for (let page = 1; ; page++) {
      const { repositories } = z.object({ repositories: z.array(repoSchema) }).parse(
        await api(token, `/user/installations/${installation}/repositories?per_page=100&page=${page}`),
      );
      for (const item of repositories) repoMap.set(item.id, item);
      if (repositories.length < 100) break;
      if (page === 10) throw new Error('Too many GitHub repositories');
    }
  }
  return [...repoMap.values()].map(repo => ({ id: repo.id, fullName: repo.full_name, name: repo.full_name.split('/')[1], private: repo.private }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName));
}

export async function registerGithubRoutes(app: FastifyInstance) {
  const { clientId, clientSecret, slug } = config.github;
  const redirectUri = callbackUrl();
  const configured = Boolean(clientId && clientSecret && redirectUri);
  const connections = new Map<string, Connection>();
  const pending = new Map<string, Pending>();
  function prune() {
    for (const map of [connections, pending] as const) {
      for (const [key, value] of map) if (value.expires <= Date.now()) map.delete(key);
    }
  }
  const timer = setInterval(prune, 60_000);
  timer.unref();
  app.addHook('onClose', async () => { clearInterval(timer); connections.clear(); pending.clear(); });
  const admin = { preHandler: requireAdmin, onRequest: async (_req: unknown, reply: import('fastify').FastifyReply) => {
    reply.header('Cache-Control', 'no-store');
  } };

  app.get(`${prefix}/status`, admin, async req => {
    prune();
    const connection = connections.get(req.authUser!.sessionId);
    return { configured, connected: Boolean(connection), login: connection?.login,
      installUrl: configured && /^[a-z0-9-]+$/.test(slug) ? `https://github.com/apps/${slug}/installations/new` : undefined };
  });
  app.get(`${prefix}/connect`, admin, async (req, reply) => {
    if (!configured) return reply.redirect('/?github=error');
    prune();
    const state = crypto.randomBytes(32).toString('base64url');
    const verifier = crypto.randomBytes(32).toString('base64url');
    pending.set(req.authUser!.sessionId, { state, verifier, expires: Date.now() + 10 * 60_000 });
    const query = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri!, state,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    return reply.redirect(`https://github.com/login/oauth/authorize?${query}`);
  });
  app.get(callbackPath, { ...admin, logLevel: 'silent' }, async (req, reply) => {
    prune();
    const key = req.authUser!.sessionId;
    const attempt = pending.get(key);
    const query = callbackQuery.safeParse(req.query);
    if (!configured || !attempt || attempt.exchanging || !query.success || query.data.state !== attempt.state) return reply.redirect('/?github=error');
    attempt.exchanging = true;
    try {
      const data = tokenSchema.parse(await githubJson('https://github.com/login/oauth/access_token', {
        method: 'POST', headers: { Accept: 'application/json' }, body: new URLSearchParams({
          client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri!, code: query.data.code, code_verifier: attempt.verifier,
        }),
      }));
      const token = data.access_token;
      const { login } = z.object({ login: z.string() }).parse(await api(token, '/user'));
      if (pending.get(key) !== attempt || attempt.expires <= Date.now()) return reply.redirect('/?github=error');
      connections.set(key, { token, login, expires: Date.now() + Math.min(data.expires_in ?? 28_800, 28_800) * 1000 });
      return reply.redirect('/?github=connected');
    } catch {
      return reply.redirect('/?github=error');
    } finally {
      if (pending.get(key) === attempt) pending.delete(key);
    }
  });
  app.delete(`${prefix}/connection`, admin, async req => {
    connections.delete(req.authUser!.sessionId);
    pending.delete(req.authUser!.sessionId);
    return { ok: true };
  });
  app.get(`${prefix}/repos`, admin, async (req, reply) => {
    prune();
    const c = connections.get(req.authUser!.sessionId);
    if (!c) return reply.code(409).send({ error: 'Connect GitHub first.' });
    try { return { repos: await listRepos(c.token) }; } catch {
      return reply.code(502).send({ error: 'Unable to load repositories. Check GitHub access or reconnect.' });
    }
  });
}
