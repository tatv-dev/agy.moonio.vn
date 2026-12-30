import os from 'node:os';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { logAudit, requireAdmin, requireAuth } from '../auth/session.js';
import {
  createRedactionRule,
  deleteRedactionRule,
  listRedactionRules,
  listToolcallRuleHits,
  updateRedactionRule,
} from '../security/toolcall-redaction.js';
import {
  addProviderBlockedPath,
  deleteProviderBlockedPath,
  listProviderBlockedPaths,
} from '../security/provider-path-policy.js';
import { listExternalProviders } from '../external/store.js';
import { diagnosticCache } from './diagnostic-cache.js';
import { historyCaches } from './cli-history-cache.js';
import { checkAgyRuntime, checkAgyVersion, checkCliUpdate, checkCodexRuntime, checkOpenCodeRuntime, updateCli } from './runtime-status.js';
import {
  AGY_QUOTA_TTL_MS,
  fetchAgyProfileQuota,
  getCachedAgyProfileQuotas,
  refreshAllAgyProfileQuotas,
  startAgyQuotaPoller,
} from './agy-quota-cache.js';
import {
  checkDirectoryAccess,
  getCliRunAs,
  getEnvDefaultRunAs,
  getServiceIdentity,
  listSystemUsersAndGroups,
  setCliRunAs,
} from './cli-identity.js';
import { profileOwnership } from './codex-ownership.js';
import { codexFor, codexMaintenance, getCodexLiveProcesses, stopCodex, withIdleCodex } from '../codex/provider.js';
import { agyProfileExists, getActiveAgyProfileId, getProjectAgyProfileId } from '../antigravity/agy-profiles.js';
import { acpManager } from '../antigravity/acp-bridge.js';
import { getDb } from '../db/index.js';
import { canUserAccessProject } from '../projects/access.js';
import { getProjectById } from '../projects/routes.js';

export async function registerSystemRoutes(app: FastifyInstance): Promise<void> {
  startAgyQuotaPoller();
  const agyVersion = diagnosticCache(checkAgyVersion);
  const runtimeReadiness = diagnosticCache(async () => {
    const agy = await agyVersion.get();
    const service = getServiceIdentity();
    const [agyStatus, codex, opencode] = await Promise.all([
      checkAgyRuntime(agy.cli, undefined, agy.version),
      checkCodexRuntime(),
      checkOpenCodeRuntime(),
    ]);
    return {
      checkedAt: agy.checkedAt < codex.checkedAt ? agy.checkedAt : codex.checkedAt,
      runtimes: [
        { ...agyStatus, runAs: getCliRunAs('agy') || service.label },
        { ...codex.runtime, runAs: getCliRunAs('codex') || service.label },
        { ...opencode },
      ],
    };
  });
  const caches = [
    { id: 'agy-version', label: 'AGY CLI version check', location: 'In-memory (process RAM)', cache: agyVersion },
    { id: 'runtime-status', label: 'Provider readiness check', location: 'In-memory (process RAM)', cache: runtimeReadiness },
  ];
  const cacheState = () => ({
    caches: [
      ...caches.map(({ cache, ...info }) => ({ ...info, entries: cache.entries(), bytes: cache.bytes() })),
      ...historyCaches().map(({ id, provider, label, locations, measure }) => ({ id, provider, label, locations, ...measure() })),
    ],
  });
  const adminReads = { preHandler: requireAdmin, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };

  app.get('/api/system/runtime-status', adminReads, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const data = await runtimeReadiness.get();
    const service = getServiceIdentity();
    const liveCodex = getCodexLiveProcesses();
    return {
      ...data,
      runtimes: data.runtimes.map(r => r.id === 'codex'
        ? { ...r, runAs: getCliRunAs('codex') || service.label, liveProcesses: liveCodex }
        : r.id === 'agy'
          ? { ...r, runAs: getCliRunAs('agy') || service.label }
          : { ...r }),
    };
  });

  app.get('/api/system/runtime-updates', {
    preHandler: requireAdmin,
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const data = await runtimeReadiness.get();
    const agyVer = data.runtimes.find(r => r.id === 'agy')?.version;
    const codexVer = data.runtimes.find(r => r.id === 'codex')?.version;
    const opencodeVer = data.runtimes.find(r => r.id === 'opencode')?.version;
    const [agy, codex, opencode] = await Promise.all([
      checkCliUpdate('agy', agyVer),
      checkCliUpdate('codex', codexVer),
      checkCliUpdate('opencode', opencodeVer),
    ]);
    return { checkedAt: new Date().toISOString(), updates: { agy, codex, opencode } };
  });

  app.post('/api/system/runtime-update', {
    preHandler: requireAdmin,
    config: { rateLimit: { max: 4, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const id = (req.body as { id?: unknown } | undefined)?.id;
    if (id !== 'agy' && id !== 'codex' && id !== 'opencode') {
      return reply.code(400).send({ error: 'Invalid runtime ID. Expected "agy", "codex", or "opencode".' });
    }
    const result = await updateCli(id);
    if (id === 'codex' && result.ok) stopCodex();
    agyVersion.clear();
    runtimeReadiness.clear();
    logAudit(req.authUser!.id, 'system.cli_update', `${id}:${result.previousVersion ?? 'unknown'}->${result.version ?? 'unknown'}:${result.ok ? 'ok' : 'failed'}`, req.ip);
    if (!result.ok) {
      return reply.code(502).send({ error: result.detail, ...result });
    }
    return result;
  });

  app.get('/api/system/cache', adminReads, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return cacheState();
  });

  app.post('/api/system/cache/clear', {
    preHandler: requireAdmin,
    config: { rateLimit: { max: 8, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const body = req.body;
    const targets = [...caches, ...historyCaches().map(cache => ({ id: cache.id, cache }))];
    const cache = body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 1 && 'id' in body
      ? targets.find(({ id }) => id === body.id) : undefined;
    if (!cache) return reply.code(400).send({ error: 'Unknown cache ID.' });
    const entries = cache.cache.clear();
    logAudit(req.authUser!.id, 'system.cache_clear', cache.id, req.ip);
    return { ...cacheState(), cleared: { id: cache.id, entries } };
  });

  const buildIdentityPayload = () => {
    const sys = listSystemUsersAndGroups();
    return {
      ...sys,
      serviceAccount: getServiceIdentity(),
      envDefaults: {
        agy: getEnvDefaultRunAs('agy'),
        codex: getEnvDefaultRunAs('codex'),
      },
      current: {
        agy: getCliRunAs('agy'),
        codex: getCliRunAs('codex'),
      },
    };
  };

  app.get('/api/system/cli-identities', adminReads, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return buildIdentityPayload();
  });

  app.put('/api/system/cli-identities', {
    preHandler: requireAdmin,
    config: { rateLimit: { max: 12, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const body = req.body as { agy?: unknown; codex?: unknown } | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return reply.code(400).send({ error: 'Invalid request body.' });
    }
    if (codexMaintenance()) return reply.code(409).send({ error: 'Profile sync in progress.' });
    const prevCodex = getCliRunAs('codex');
    try {
      if (typeof body.agy === 'string') setCliRunAs('agy', body.agy);
      if (typeof body.codex === 'string') setCliRunAs('codex', body.codex);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Invalid user or group.' });
    }
    const nextCodex = getCliRunAs('codex');
    if (nextCodex !== prevCodex) stopCodex();
    agyVersion.clear();
    runtimeReadiness.clear();
    logAudit(req.authUser!.id, 'system.cli_identity_update', `agy=${getCliRunAs('agy') || 'default'},codex=${nextCodex || 'default'}`, req.ip);
    return buildIdentityPayload();
  });

  app.post('/api/system/cli-identities/check-access', {
    preHandler: requireAdmin,
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const body = req.body as { runAs?: unknown } | undefined;
    const rawRunAs = typeof body?.runAs === 'string' ? body.runAs : '';
    try {
      return await checkDirectoryAccess(rawRunAs);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not check directory access.' });
    }
  });

  app.get('/api/system/cli-identities/codex-ownership', adminReads, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (codexMaintenance()) return reply.code(409).send({ error: 'Profile sync in progress.' });
    return { report: await profileOwnership() };
  });

  app.post('/api/system/cli-identities/fix-codex-profile', {
    preHandler: requireAdmin,
    config: { rateLimit: { max: 6, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      const owner = (req.body as { owner?: unknown } | undefined)?.owner;
      if (typeof owner !== 'string' || owner !== (getCliRunAs('codex') || getServiceIdentity().label)) {
        return reply.code(409).send({ error: 'Refresh Settings and confirm the saved Codex user/group.' });
      }
      const result = await withIdleCodex(() => profileOwnership(true, owner));
      if (!result) return reply.code(400).send({ error: 'Configure Codex on Linux first.' });
      runtimeReadiness.clear();
      logAudit(req.authUser!.id, 'system.codex_profile_chown', result.owner, req.ip);
      const profiles = await Promise.all(result.profiles.map(async profile => {
        if (profile.error || profile.mismatches) return profile;
        try {
          const state = await codexFor(profile.id).accountState(req.authUser!.sessionId);
          return { ...profile, status: state.connected ? 'Connected' : 'Not signed in' };
        } catch { return { ...profile, error: 'Codex startup or account check failed.' }; }
      }));
      return { report: { owner: result.owner, profiles } };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not sync Codex profile ownership.' });
    }
  });

  // Quota belongs to the Google account of the selected AGY profile, not the AGY Control user.
  app.get('/api/system/agy-usage/profiles', { preHandler: requireAdmin, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { refresh } = req.query as { refresh?: string };
    const force = refresh === '1' || refresh === 'true';
    if (force) {
      const profiles = await refreshAllAgyProfileQuotas(true);
      return { profiles, intervalMs: AGY_QUOTA_TTL_MS, refreshing: false };
    }
    const { profiles, hasStale } = getCachedAgyProfileQuotas();
    if (hasStale) {
      void refreshAllAgyProfileQuotas(false);
    }
    return { profiles, intervalMs: AGY_QUOTA_TTL_MS, refreshing: hasStale };
  });

  app.get('/api/system/agy-usage', { preHandler: requireAdmin, config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { profileId: requested, projectId, sessionId, refresh } = req.query as { profileId?: string; projectId?: string; sessionId?: string; refresh?: string };
    const forceRefresh = refresh === '1' || refresh === 'true';
    let targetProfileId: string;
    if (requested) {
      if (!agyProfileExists(requested)) {
        return reply.code(404).send({ error: 'AGY profile not found' });
      }
      targetProfileId = requested;
    } else if (sessionId) {
      const sessionRow = getDb()
        .prepare('SELECT id, project_id FROM agent_sessions WHERE id = ? AND user_id = ?')
        .get(sessionId, req.authUser!.id) as { id: string; project_id: string } | undefined;
      if (sessionRow) {
        if (!canUserAccessProject(req.authUser!, sessionRow.project_id)) {
          return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
        }
        const liveProfileId = acpManager.getActiveProfileId(sessionRow.id);
        targetProfileId = liveProfileId && agyProfileExists(liveProfileId)
          ? liveProfileId
          : getProjectAgyProfileId(req.authUser!.id, sessionRow.project_id);
      } else if (projectId) {
        if (!canUserAccessProject(req.authUser!, projectId)) {
          return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
        }
        if (!getProjectById(projectId)) return reply.code(404).send({ error: 'Project not found' });
        targetProfileId = getProjectAgyProfileId(req.authUser!.id, projectId);
      } else {
        targetProfileId = getActiveAgyProfileId();
      }
    } else if (projectId) {
      if (!canUserAccessProject(req.authUser!, projectId)) {
        return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
      }
      if (!getProjectById(projectId)) return reply.code(404).send({ error: 'Project not found' });
      targetProfileId = getProjectAgyProfileId(req.authUser!.id, projectId);
    } else {
      targetProfileId = getActiveAgyProfileId();
    }
    const snap = await fetchAgyProfileQuota(targetProfileId, forceRefresh);
    if (snap.authState !== 'signed_in') {
      return reply.code(503).send({
        error: snap.error || 'Quota unavailable. Check that AGY CLI v1.5.22 or newer is installed and signed in for this profile.',
        authState: snap.authState,
      });
    }
    return {
      text: snap.text,
      checkedAt: snap.checkedAt,
      profileId: snap.profileId,
      profileName: snap.profileName,
      groups: snap.groups,
      hasOtherLines: snap.hasOtherLines,
      authState: snap.authState,
      summary: snap.summary,
    };
  });

  app.get('/api/system/status', { preHandler: requireAuth }, async () => {
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = totalMem - freeMem;
    const { cli, version } = await agyVersion.get();

    return {
      hostname: os.hostname(),
      platform: os.platform(),
      release: os.release(),
      uptimeSec: Math.floor(os.uptime()),
      loadAvg: os.loadavg().map((v) => Number(v.toFixed(2))),
      memory: {
        totalMb: Math.round(totalMem / (1024 * 1024)),
        usedMb: Math.round(usedMem / (1024 * 1024)),
        percent: Math.round((usedMem / totalMem) * 100),
      },
      agy: { available: cli === 'available', version },
    };
  });

  const ruleBody = z.object({
    name: z.string().trim().min(1).max(120),
    scope: z.enum(['git_config', 'env_file', 'private_key', 'db_uri', 'custom']),
    pathPattern: z.string().max(500).default(''),
    valuePattern: z.string().max(200).default(''),
    replacement: z.string().min(1).max(64).default('***'),
    enabled: z.boolean().default(true),
  });

  app.get('/api/system/toolcall-rules', { preHandler: requireAdmin }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const hitsByRule = listToolcallRuleHits('redaction');
    return {
      rules: listRedactionRules().map((rule) => ({
        ...rule,
        hits: hitsByRule[rule.id] ?? [],
      })),
    };
  });

  app.post('/api/system/toolcall-rules', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = ruleBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid rule payload.' });
    try {
      const rule = createRedactionRule(parsed.data);
      logAudit(req.authUser!.id, 'toolcall_rule.create', `${rule.name} (${rule.scope})`, req.ip);
      return reply.code(201).send({ rule });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not create rule.' });
    }
  });

  app.patch('/api/system/toolcall-rules/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = ruleBody.partial().safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid rule payload.' });
    try {
      const rule = updateRedactionRule(id, parsed.data);
      if (!rule) return reply.code(404).send({ error: 'Rule not found.' });
      logAudit(req.authUser!.id, 'toolcall_rule.update', `${rule.name} (${rule.enabled ? 'enabled' : 'disabled'})`, req.ip);
      return { rule };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not update rule.' });
    }
  });

  app.delete('/api/system/toolcall-rules/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const deleted = deleteRedactionRule(id);
      if (!deleted) return reply.code(404).send({ error: 'Rule not found.' });
      logAudit(req.authUser!.id, 'toolcall_rule.delete', id, req.ip);
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not delete rule.' });
    }
  });

  app.get('/api/system/toolcall-blocked-paths', { preHandler: requireAdmin }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const hitsByRule = listToolcallRuleHits('blocked_path');
    return {
      items: listProviderBlockedPaths().map((item) => ({
        ...item,
        hits: hitsByRule[item.id] ?? [],
      })),
      providers: listExternalProviders().map((p) => ({
        id: p.id,
        name: p.name,
        enabled: p.enabled,
      })),
    };
  });

  app.post('/api/system/toolcall-blocked-paths', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = z.object({
      providerId: z.string().trim().min(1).max(128),
      pathPattern: z.string().trim().min(1).max(500),
    }).safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid blocked path payload.' });
    try {
      const item = addProviderBlockedPath(parsed.data);
      logAudit(req.authUser!.id, 'toolcall_blocked_path.create', 'toolcall_policy', item.id);
      return reply.code(201).send({ item });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not add blocked path.' });
    }
  });

  app.delete('/api/system/toolcall-blocked-paths/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const deleted = deleteProviderBlockedPath(id);
    if (!deleted) return reply.code(404).send({ error: 'Blocked path rule not found.' });
    logAudit(req.authUser!.id, 'toolcall_blocked_path.delete', 'toolcall_policy', id);
    return { ok: true };
  });
}
