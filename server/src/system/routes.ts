import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { requireAuth } from '../auth/session.js';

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
