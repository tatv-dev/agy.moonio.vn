import os from 'node:os';
import { stripVTControlCharacters } from 'node:util';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { requireAdmin, requireAuth } from '../auth/session.js';

const execFileAsync = promisify(execFile);

let cachedAgyVersion: { value: string; available: boolean; checkedAt: number } | null = null;

async function checkAgyVersion(): Promise<{ available: boolean; version: string }> {
  const now = Date.now();
  if (cachedAgyVersion && now - cachedAgyVersion.checkedAt < 30_000) {
    return { available: cachedAgyVersion.available, version: cachedAgyVersion.value };
  }
  try {
    const { stdout } = await execFileAsync(config.agyBin, ['--version'], {
      timeout: 3000,
      windowsHide: true,
    });
    const version = stdout.trim() || 'installed';
    cachedAgyVersion = { value: version, available: true, checkedAt: now };
    return { available: true, version };
  } catch {
    cachedAgyVersion = { value: 'unavailable', available: false, checkedAt: now };
    return { available: false, version: 'unavailable' };
  }
}

export async function registerSystemRoutes(app: FastifyInstance): Promise<void> {
  // Quota belongs to the Google account of the service profile, not the AGY Control user.
  let quotaInFlight: Promise<{ text: string; checkedAt: string }> | undefined;
  app.get('/api/system/agy-usage', { preHandler: requireAdmin, config: { rateLimit: { max: 8, timeWindow: '1 minute' } } }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    quotaInFlight ??= execFileAsync(config.agyBin, ['usage', '--output-format', 'text'], {
      timeout: 12_000,
      maxBuffer: 32 * 1024,
      windowsHide: true,
    }).then(({ stdout }) => {
      const text = stripVTControlCharacters(stdout).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
      if (!text) throw new Error('Empty quota response');
      return { text, checkedAt: new Date().toISOString() };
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
    const agy = await checkAgyVersion();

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
      agy,
    };
  });
}
