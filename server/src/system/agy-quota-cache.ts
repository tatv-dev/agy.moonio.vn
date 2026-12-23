import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stripVTControlCharacters } from 'node:util';
import { config } from '../config.js';
import { getAgyProfileEnv, listAgyProfiles } from '../antigravity/agy-profiles.js';
import { applyRunAsEnv, wrapCliCommand } from './cli-identity.js';
import { parseAgyUsage, type QuotaGroup } from './agy-usage.js';

const execFileAsync = promisify(execFile);

export const AGY_QUOTA_TTL_MS = 5 * 60_000;
const SIGNED_OUT_RE = /not (?:signed|logged) in|unauthenticated|authentication required|login required|please (?:log|sign) in|no credentials/i;

export type AgyProfileAuthState = 'signed_in' | 'signed_out' | 'error' | 'unknown';

export type AgyProfileQuotaSnapshot = {
  profileId: string;
  profileName: string;
  authState: AgyProfileAuthState;
  checkedAt: string | null;
  text: string;
  groups: QuotaGroup[];
  hasOtherLines: boolean;
  summary: string;
  error?: string;
};

const cache = new Map<string, AgyProfileQuotaSnapshot>();
const inFlight = new Map<string, Promise<AgyProfileQuotaSnapshot>>();
let pollerStarted = false;
let warmupTimer: NodeJS.Timeout | undefined;
let intervalTimer: NodeJS.Timeout | undefined;

function cleanText(raw: string): string {
  return stripVTControlCharacters(raw).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
}

function buildSummary(groups: QuotaGroup[], text: string): string {
  if (groups.length > 0) {
    const parts = groups
      .flatMap((g) => g.limits.map((l) => `${g.name} (${l.label}): ${l.remaining}`))
      .slice(0, 4);
    if (parts.length > 0) return parts.join(' · ');
  }
  const firstLine = text.split(/\r?\n/).find((l) => l.trim())?.trim() ?? '';
  return firstLine ? firstLine.slice(0, 140) : 'Signed in';
}

function isFresh(entry: AgyProfileQuotaSnapshot | undefined): boolean {
  if (!entry || !entry.checkedAt) return false;
  const ts = Date.parse(entry.checkedAt);
  return Number.isFinite(ts) && Date.now() - ts < AGY_QUOTA_TTL_MS;
}

export function invalidateAgyProfileQuota(profileId?: string): void {
  if (profileId) cache.delete(profileId);
  else cache.clear();
}

export async function fetchAgyProfileQuota(profileId: string, force = false): Promise<AgyProfileQuotaSnapshot> {
  const profiles = listAgyProfiles();
  const profileName = profiles.find((p) => p.id === profileId)?.name ?? profileId;

  if (!force) {
    const existing = cache.get(profileId);
    if (isFresh(existing) && existing) {
      return { ...existing, profileName };
    }
  }

  const running = inFlight.get(profileId);
  if (running) return running;

  const task = (async (): Promise<AgyProfileQuotaSnapshot> => {
    const checkedAt = new Date().toISOString();
    const cmd = wrapCliCommand('agy', config.agyBin, ['usage', '--output-format', 'text']);
    try {
      const { stdout, stderr } = await execFileAsync(cmd.bin, cmd.args, {
        env: applyRunAsEnv(getAgyProfileEnv(profileId), 'agy'),
        timeout: 12_000,
        maxBuffer: 32 * 1024,
        windowsHide: true,
      });
      const text = cleanText(stdout);
      const errText = cleanText(stderr);
      const combined = [text, errText].filter(Boolean).join('\n');

      if (SIGNED_OUT_RE.test(combined)) {
        const snap: AgyProfileQuotaSnapshot = {
          profileId,
          profileName,
          authState: 'signed_out',
          checkedAt,
          text: '',
          groups: [],
          hasOtherLines: false,
          summary: 'Not signed in',
        };
        cache.set(profileId, snap);
        return snap;
      }

      if (!text) {
        const snap: AgyProfileQuotaSnapshot = {
          profileId,
          profileName,
          authState: 'error',
          checkedAt,
          text: '',
          groups: [],
          hasOtherLines: false,
          summary: 'Empty quota response',
          error: 'Empty quota response from AGY CLI.',
        };
        cache.set(profileId, snap);
        return snap;
      }

      const parsed = parseAgyUsage(text);
      const snap: AgyProfileQuotaSnapshot = {
        profileId,
        profileName,
        authState: 'signed_in',
        checkedAt,
        text,
        groups: parsed.groups,
        hasOtherLines: parsed.hasOtherLines,
        summary: buildSummary(parsed.groups, text),
      };
      cache.set(profileId, snap);
      return snap;
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      const combined = cleanText([e.stdout ?? '', e.stderr ?? '', e.message ?? ''].filter(Boolean).join('\n'));
      const signedOut = SIGNED_OUT_RE.test(combined);
      const firstLine = combined.split(/\r?\n/).find((l) => l.trim())?.slice(0, 160) ?? 'Quota unavailable';
      const snap: AgyProfileQuotaSnapshot = {
        profileId,
        profileName,
        authState: signedOut ? 'signed_out' : 'error',
        checkedAt,
        text: '',
        groups: [],
        hasOtherLines: false,
        summary: signedOut ? 'Not signed in' : 'Auth error or quota unavailable',
        error: signedOut ? 'Not signed in' : firstLine,
      };
      cache.set(profileId, snap);
      return snap;
    } finally {
      inFlight.delete(profileId);
    }
  })();

  inFlight.set(profileId, task);
  return task;
}

export function getCachedAgyProfileQuotas(): { profiles: AgyProfileQuotaSnapshot[]; hasStale: boolean } {
  const list = listAgyProfiles();
  const validIds = new Set(list.map((p) => p.id));
  for (const key of cache.keys()) {
    if (!validIds.has(key)) cache.delete(key);
  }
  let hasStale = false;
  const profiles = list.map((p): AgyProfileQuotaSnapshot => {
    const cached = cache.get(p.id);
    if (!cached || !isFresh(cached)) hasStale = true;
    if (cached) return { ...cached, profileName: p.name };
    return {
      profileId: p.id,
      profileName: p.name,
      authState: 'unknown',
      checkedAt: null,
      text: '',
      groups: [],
      hasOtherLines: false,
      summary: '',
    };
  });
  return { profiles, hasStale };
}

let refreshAllPromise: Promise<AgyProfileQuotaSnapshot[]> | null = null;

export async function refreshAllAgyProfileQuotas(force = false): Promise<AgyProfileQuotaSnapshot[]> {
  if (refreshAllPromise && !force) return refreshAllPromise;
  const run = (async () => {
    const list = listAgyProfiles();
    const results: AgyProfileQuotaSnapshot[] = [];
    for (const p of list) {
      results.push(await fetchAgyProfileQuota(p.id, force));
    }
    return results;
  })().finally(() => {
    if (refreshAllPromise === run) refreshAllPromise = null;
  });
  refreshAllPromise = run;
  return run;
}

export function startAgyQuotaPoller(): void {
  if (pollerStarted || config.nodeEnv === 'test') return;
  pollerStarted = true;
  warmupTimer = setTimeout(() => {
    void refreshAllAgyProfileQuotas(false);
  }, 3000);
  warmupTimer.unref();
  intervalTimer = setInterval(() => {
    void refreshAllAgyProfileQuotas(true);
  }, AGY_QUOTA_TTL_MS);
  intervalTimer.unref();
}

export function stopAgyQuotaPoller(): void {
  pollerStarted = false;
  if (warmupTimer) clearTimeout(warmupTimer);
  if (intervalTimer) clearInterval(intervalTimer);
  warmupTimer = undefined;
  intervalTimer = undefined;
}
