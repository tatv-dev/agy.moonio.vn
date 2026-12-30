import crypto from 'node:crypto';
import path from 'node:path';
import { getDb } from '../db/index.js';
import { recordToolcallRuleHit } from './toolcall-redaction.js';

export interface ProviderBlockedPath {
  id: string;
  providerId: string;
  pathPattern: string;
  createdAt: number;
}

type BlockedPathRow = {
  id: string;
  provider_id: string;
  path_pattern: string;
  created_at: number;
};

let cachedBlockedPaths: ProviderBlockedPath[] | null = null;

export function invalidateBlockedPathsCache(): void {
  cachedBlockedPaths = null;
}

function mapRow(row: BlockedPathRow): ProviderBlockedPath {
  return {
    id: row.id,
    providerId: row.provider_id,
    pathPattern: row.path_pattern,
    createdAt: row.created_at,
  };
}

export function listProviderBlockedPaths(): ProviderBlockedPath[] {
  if (cachedBlockedPaths) return cachedBlockedPaths;
  const rows = getDb()
    .prepare('SELECT id, provider_id, path_pattern, created_at FROM toolcall_provider_blocked_paths ORDER BY created_at DESC')
    .all() as BlockedPathRow[];
  cachedBlockedPaths = rows.map(mapRow);
  return cachedBlockedPaths;
}

export function addProviderBlockedPath(input: { providerId: string; pathPattern: string }): ProviderBlockedPath {
  const providerId = input.providerId.trim();
  const pathPattern = input.pathPattern.trim();
  if (!providerId || providerId.length > 128) {
    throw new Error('Select a valid custom provider.');
  }
  if (!pathPattern || pathPattern.length > 500 || /[\r\n\0]/.test(pathPattern)) {
    throw new Error('Path pattern must be 1–500 characters without newlines.');
  }
  const db = getDb();
  if (providerId !== '*') {
    const exists = db.prepare('SELECT 1 FROM external_providers WHERE id = ?').get(providerId);
    if (!exists) {
      throw new Error('Selected custom provider does not exist.');
    }
  }
  const id = crypto.randomUUID();
  const now = Date.now();
  try {
    db.prepare(
      'INSERT INTO toolcall_provider_blocked_paths (id, provider_id, path_pattern, created_at) VALUES (?, ?, ?, ?)',
    ).run(id, providerId, pathPattern, now);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      throw new Error('This path rule already exists for the selected provider.');
    }
    throw err;
  }
  invalidateBlockedPathsCache();
  return { id, providerId, pathPattern, createdAt: now };
}

export function deleteProviderBlockedPath(id: string): boolean {
  const db = getDb();
  const res = db
    .prepare('DELETE FROM toolcall_provider_blocked_paths WHERE id = ?')
    .run(id);
  if (res.changes > 0) {
    db.prepare("DELETE FROM toolcall_rule_hits WHERE rule_type = 'blocked_path' AND rule_id = ?").run(id);
  }
  invalidateBlockedPathsCache();
  return res.changes > 0;
}

export function getBlockedEntriesForProvider(providerId?: string): ProviderBlockedPath[] {
  if (!providerId) return [];
  return listProviderBlockedPaths().filter(
    (entry) => entry.providerId === '*' || entry.providerId === providerId,
  );
}

export function getBlockedPatternsForProvider(providerId?: string): string[] {
  return getBlockedEntriesForProvider(providerId).map((entry) => entry.pathPattern);
}

function normalizeSlashPath(value: string): string {
  const normalized = value.replace(/\\/g, '/').trim();
  if (normalized.length > 1 && normalized.endsWith('/')) {
    return normalized.slice(0, -1);
  }
  return normalized;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function globToRegex(pattern: string, caseInsensitive: boolean): RegExp {
  let regex = '';
  let i = 0;
  while (i < pattern.length) {
    if (pattern[i] === '*' && pattern[i + 1] === '*') {
      regex += '.*';
      i += 2;
      if (pattern[i] === '/') {
        regex += '(?:.*/)?';
        i++;
      }
    } else if (pattern[i] === '*') {
      regex += '[^/]*';
      i++;
    } else {
      regex += escapeRegex(pattern[i]);
      i++;
    }
  }
  return new RegExp(`^${regex}$`, caseInsensitive ? 'i' : '');
}

function isAbsolutePattern(normPat: string): boolean {
  return normPat.startsWith('/') || /^[A-Za-z]:\//.test(normPat);
}

export function findBlockedPathEntry(
  providerId: string | undefined,
  fullPath: string,
  relPath?: string,
): ProviderBlockedPath | null {
  const entries = getBlockedEntriesForProvider(providerId);
  if (entries.length === 0) return null;

  const isWin = process.platform === 'win32';
  const rawFull = normalizeSlashPath(fullPath);
  const rawRel = relPath ? normalizeSlashPath(relPath).replace(/^\.\//, '') : '';
  const normFull = isWin ? rawFull.toLowerCase() : rawFull;
  const normRel = isWin ? rawRel.toLowerCase() : rawRel;

  for (const entry of entries) {
    const rawPat = normalizeSlashPath(entry.pathPattern).replace(/^\.\//, '');
    if (!rawPat) continue;
    const normPat = isWin ? rawPat.toLowerCase() : rawPat;

    if (rawPat.includes('*')) {
      const re = globToRegex(rawPat, isWin);
      if (re.test(rawFull) || (rawRel && re.test(rawRel))) return entry;
      continue;
    }

    if (isAbsolutePattern(rawPat)) {
      if (normFull === normPat || normFull.startsWith(`${normPat}/`)) return entry;
      continue;
    }

    if (
      normRel === normPat ||
      (normRel && normRel.startsWith(`${normPat}/`)) ||
      (normRel && new RegExp(`(?:^|/)${escapeRegex(normPat)}(?:/|$)`).test(normRel)) ||
      new RegExp(`(?:^|/)${escapeRegex(normPat)}(?:/|$)`).test(normFull)
    ) {
      return entry;
    }
  }

  return null;
}

export function findBlockedPathMatch(
  providerId: string | undefined,
  fullPath: string,
  relPath?: string,
): string | null {
  return findBlockedPathEntry(providerId, fullPath, relPath)?.pathPattern ?? null;
}

export function assertProviderPathAllowed(
  providerId: string | undefined,
  fullPath: string,
  relPath?: string,
  providerLabel?: string,
): void {
  const matched = findBlockedPathEntry(providerId, fullPath, relPath);
  if (matched) {
    recordToolcallRuleHit('blocked_path', matched.id, providerLabel || providerId);
    throw new Error(`Access denied: path is blocked for this provider (${matched.pathPattern}).`);
  }
}

export function assertProviderCommandAllowed(
  providerId: string | undefined,
  command: string,
  cwd: string,
  projectRoot: string,
  providerLabel?: string,
): void {
  const relCwd = path.relative(projectRoot, cwd).replace(/\\/g, '/');
  assertProviderPathAllowed(providerId, cwd, relCwd === '' ? '.' : relCwd, providerLabel);

  const entries = getBlockedEntriesForProvider(providerId);
  if (entries.length === 0) return;

  const isWin = process.platform === 'win32';
  const normCmd = command.replace(/\\/g, '/');
  const flags = isWin ? 'i' : '';

  for (const entry of entries) {
    const rawPat = normalizeSlashPath(entry.pathPattern).replace(/^\.\//, '');
    if (!rawPat) continue;

    if (rawPat.includes('*')) {
      const re = globToRegex(rawPat, isWin);
      const tokens = normCmd.split(/[\s"'`;|&<>()]+/).filter(Boolean);
      if (tokens.some((tok) => re.test(tok))) {
        recordToolcallRuleHit('blocked_path', entry.id, providerLabel || providerId);
        throw new Error(`Command blocked: references restricted path "${entry.pathPattern}" for this provider.`);
      }
      continue;
    }

    if (isAbsolutePattern(rawPat)) {
      const absRe = new RegExp(
        `(?:^|[\\s"'=:(;&|<>])${escapeRegex(rawPat)}(?:$|[\\s"'/;)|&<>])`,
        flags,
      );
      if (absRe.test(normCmd)) {
        recordToolcallRuleHit('blocked_path', entry.id, providerLabel || providerId);
        throw new Error(`Command blocked: references restricted path "${entry.pathPattern}" for this provider.`);
      }
      continue;
    }

    const relRe = new RegExp(
      `(?:^|[\\s"'=/\\\\:;(&|<>])${escapeRegex(rawPat)}(?:$|[\\s"'/\\\\:;)|&<>])`,
      flags,
    );
    if (relRe.test(normCmd)) {
      recordToolcallRuleHit('blocked_path', entry.id, providerLabel || providerId);
      throw new Error(`Command blocked: references restricted path "${entry.pathPattern}" for this provider.`);
    }
  }
}
