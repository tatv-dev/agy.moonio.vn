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

const execFileAsync = promisify(execFile);

export async function registerSystemRoutes(app: FastifyInstance): Promise<void> {
  const agyVersion = diagnosticCache(checkAgyVersion);
  const runtimeReadiness = diagnosticCache(async () => {
    const agy = await agyVersion.get();
    const [agyStatus, codex] = await Promise.all([checkAgyRuntime(agy.cli), checkCodexRuntime()]);
    return {
      checkedAt: agy.checkedAt < codex.checkedAt ? agy.checkedAt : codex.checkedAt,
      runtimes: [agyStatus, codex.runtime],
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
  // Quota belongs to the Google account of the service profile, not the AGY Control user.
  let quotaInFlight: Promise<{ text: string; checkedAt: string } & ReturnType<typeof parseAgyUsage>> | undefined;
  app.get('/api/system/agy-usage', { preHandler: requireAdmin, config: { rateLimit: { max: 8, timeWindow: '1 minute' } } }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    quotaInFlight ??= execFileAsync(config.agyBin, ['usage', '--output-format', 'text'], {
      timeout: 12_000,
      maxBuffer: 32 * 1024,
      windowsHide: true,
    }).then(({ stdout }) => {
      const text = stripVTControlCharacters(stdout).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
      if (!text) throw new Error('Empty quota response');
      return { text, checkedAt: new Date().toISOString(), ...parseAgyUsage(text) };
    }).finally(() => { quotaInFlight = undefined; });
    try {
      return await quotaInFlight;
    } catch {
      return reply.code(503).send({ error: 'Quota unavailable. Check that AGY CLI v1.5.22 or newer is installed and signed in to a supported Google account.' });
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
