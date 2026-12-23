import os from 'node:os';
import { stripVTControlCharacters } from 'node:util';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { logAudit, requireAdmin, requireAuth } from '../auth/session.js';
import { parseAgyUsage } from './agy-usage.js';
import { diagnosticCache } from './diagnostic-cache.js';
import { checkAgyRuntime, checkAgyVersion, checkCodexRuntime } from './runtime-status.js';
import {
  applyRunAsEnv,
  checkDirectoryAccess,
  fixCodexProfileOwnership,
  getCliRunAs,
  getEnvDefaultRunAs,
  getServiceIdentity,
  listSystemUsersAndGroups,
  setCliRunAs,
  wrapCliCommand,
} from './cli-identity.js';
import { stopCodex } from '../codex/provider.js';
import { agyProfileExists, getActiveAgyProfileId, getAgyProfileEnv, getProjectAgyProfileId, listAgyProfiles } from '../antigravity/agy-profiles.js';
import { acpManager } from '../antigravity/acp-bridge.js';
import { getDb } from '../db/index.js';
import { canUserAccessProject } from '../projects/access.js';
import { getProjectById } from '../projects/routes.js';

const execFileAsync = promisify(execFile);

export async function registerSystemRoutes(app: FastifyInstance): Promise<void> {
  const agyVersion = diagnosticCache(checkAgyVersion);
  const runtimeReadiness = diagnosticCache(async () => {
    const agy = await agyVersion.get();
    const service = getServiceIdentity();
    const [agyStatus, codex] = await Promise.all([checkAgyRuntime(agy.cli), checkCodexRuntime()]);
    return {
      checkedAt: agy.checkedAt < codex.checkedAt ? agy.checkedAt : codex.checkedAt,
      runtimes: [
        { ...agyStatus, runAs: getCliRunAs('agy') || service.label },
        { ...codex.runtime, runAs: getCliRunAs('codex') || service.label },
      ],
    };
  });
  const caches = [
    { id: 'agy-version', label: 'AGY CLI version check', cache: agyVersion },
    { id: 'runtime-status', label: 'Provider readiness check', cache: runtimeReadiness },
  ];
  const cacheState = () => ({ caches: caches.map(({ id, label, cache }) => ({ id, label, entries: cache.entries() })) });
  const adminReads = { preHandler: requireAdmin, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };

  app.get('/api/system/runtime-status', adminReads, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return await runtimeReadiness.get();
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
    const cache = body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 1 && 'id' in body
      ? caches.find(({ id }) => id === body.id) : undefined;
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

  app.post('/api/system/cli-identities/fix-codex-profile', {
    preHandler: requireAdmin,
    config: { rateLimit: { max: 6, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      stopCodex();
      const result = await fixCodexProfileOwnership();
      runtimeReadiness.clear();
      logAudit(req.authUser!.id, 'system.codex_profile_chown', result.owner, req.ip);
      return { ok: true, owner: result.owner };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not sync Codex profile ownership.' });
    }
  });

  // Quota belongs to the Google account of the selected AGY profile, not the AGY Control user.
  const quotaInFlight = new Map<string, Promise<{ text: string; checkedAt: string; profileId: string; profileName: string } & ReturnType<typeof parseAgyUsage>>>();
  app.get('/api/system/agy-usage', { preHandler: requireAdmin, config: { rateLimit: { max: 8, timeWindow: '1 minute' } } }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { profileId: requested, projectId, sessionId } = req.query as { profileId?: string; projectId?: string; sessionId?: string };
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
    const profileName = listAgyProfiles().find(p => p.id === targetProfileId)?.name ?? targetProfileId;
    let pending = quotaInFlight.get(targetProfileId);
    if (!pending) {
      const usageCmd = wrapCliCommand('agy', config.agyBin, ['usage', '--output-format', 'text']);
      pending = execFileAsync(usageCmd.bin, usageCmd.args, {
        env: applyRunAsEnv(getAgyProfileEnv(targetProfileId), 'agy'),
        timeout: 12_000,
        maxBuffer: 32 * 1024,
        windowsHide: true,
      }).then(({ stdout }) => {
        const text = stripVTControlCharacters(stdout).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
        if (!text) throw new Error('Empty quota response');
        return { text, checkedAt: new Date().toISOString(), profileId: targetProfileId, profileName, ...parseAgyUsage(text) };
      }).finally(() => { quotaInFlight.delete(targetProfileId); });
      quotaInFlight.set(targetProfileId, pending);
    }
    try {
      return await pending;
    } catch {
      return reply.code(503).send({ error: 'Quota unavailable. Check that AGY CLI v1.5.22 or newer is installed and signed in for this profile.' });
    }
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
}
