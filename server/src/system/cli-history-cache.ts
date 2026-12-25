import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.js';
import { getCliRunAs, parseRunAs } from './cli-identity.js';

function resolveUserHome(runAs: string): string | null {
  const user = parseRunAs(runAs)?.user;
  if (!user) return null;
  if (process.platform !== 'win32') {
    try {
      const lines = fs.readFileSync('/etc/passwd', 'utf8').split('\n');
      for (const line of lines) {
        if (!line || line.startsWith('#')) continue;
        const fields = line.split(':');
        if (fields[0] === user && fields[5]) return fields[5];
      }
    } catch {
      // Ignore unreadable /etc/passwd
    }
    if (user === 'root') return '/root';
  }
  return null;
}

function dedupePaths(candidates: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of candidates) {
    if (!item) continue;
    const resolved = path.resolve(item);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(resolved);
  }
  return out;
}

function getAgyHistoryTargets(): { existing: string[]; primary: string } {
  const dataDir = path.dirname(path.resolve(config.dbPath));
  const profilesDir = path.join(dataDir, 'agy-profiles');
  const profileHomes: string[] = [];
  try {
    if (fs.existsSync(profilesDir)) {
      for (const entry of fs.readdirSync(profilesDir, { withFileTypes: true })) {
        if (entry.isDirectory()) profileHomes.push(path.join(profilesDir, entry.name));
      }
    }
  } catch {
    // Ignore unreadable profiles dir
  }

  const runAsHome = resolveUserHome(getCliRunAs('agy'));
  const homeRoots = dedupePaths([...profileHomes, runAsHome, os.homedir(), config.workspaceRoot]);
  const candidates: string[] = [];
  for (const root of homeRoots) {
    candidates.push(
      path.join(root, '.gemini', 'antigravity-cli', 'brain'),
      path.join(root, '.gemini', 'antigravity-cli', 'conversations'),
      path.join(root, '.gemini', 'antigravity-cli', 'implicit'),
      path.join(root, '.gemini', 'antigravity', 'brain'),
      path.join(root, '.gemini', 'antigravity', 'conversations'),
      path.join(root, '.gemini', 'antigravity', 'implicit'),
      path.join(root, '.gemini', 'tmp'),
    );
  }

  const unique = dedupePaths(candidates);
  const existing = unique.filter((p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  });
  const primary = existing[0] ?? path.join(profileHomes[0] || runAsHome || os.homedir(), '.gemini', 'antigravity-cli', 'brain');
  return { existing, primary };
}

function getCodexHistoryTargets(): { existing: string[]; primary: string } {
  const dataDir = path.dirname(path.resolve(config.dbPath));
  const extraHomes: string[] = [];
  try {
    if (fs.existsSync(dataDir)) {
      for (const entry of fs.readdirSync(dataDir, { withFileTypes: true })) {
        if (entry.isDirectory() && /^codex-profile(?:-[a-f0-9-]{36})?$/.test(entry.name)) {
          extraHomes.push(path.join(dataDir, entry.name));
        }
      }
    }
  } catch {
    // Ignore unreadable data dir
  }

  const runAsHome = resolveUserHome(getCliRunAs('codex'));
  const codexHomes = dedupePaths([
    config.codex.home,
    ...extraHomes,
    runAsHome ? path.join(runAsHome, '.codex') : null,
    path.join(os.homedir(), '.codex'),
    path.join(config.workspaceRoot, '.codex'),
  ]);

  const candidates: string[] = [];
  for (const home of codexHomes) {
    candidates.push(
      path.join(home, 'sessions'),
      path.join(home, 'archived_sessions'),
      path.join(home, 'log'),
      path.join(home, 'logs'),
      path.join(home, 'history.jsonl'),
    );
  }

  const unique = dedupePaths(candidates);
  const existing = unique.filter((p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  });
  const primary = existing[0] ?? path.join(config.codex.home, 'sessions');
  return { existing, primary };
}

function measureTargets(targets: string[]): { entries: number; bytes: number } {
  let entries = 0;
  let bytes = 0;

  const walk = (target: string, depth: number) => {
    if (depth > 12) return;
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(target);
    } catch {
      return;
    }
    if (stat.isSymbolicLink()) return;
    if (stat.isFile()) {
      entries += 1;
      bytes += stat.size;
      return;
    }
    if (!stat.isDirectory()) return;
    let children: string[];
    try {
      children = fs.readdirSync(target);
    } catch {
      return;
    }
    for (const child of children) {
      walk(path.join(target, child), depth + 1);
    }
  };

  for (const t of targets) walk(t, 0);
  return { entries, bytes };
}

function clearTargets(targets: string[]): number {
  let cleared = 0;
  for (const target of targets) {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(target);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isFile()) {
      try {
        fs.rmSync(target, { force: true });
        cleared += 1;
      } catch {
        // Ignore removal error
      }
      continue;
    }
    if (!stat.isDirectory()) continue;
    let children: string[];
    try {
      children = fs.readdirSync(target);
    } catch {
      continue;
    }
    for (const child of children) {
      try {
        fs.rmSync(path.join(target, child), { recursive: true, force: true });
        cleared += 1;
      } catch {
        // Ignore per-entry removal error
      }
    }
  }
  return cleared;
}

export const agyCliHistoryCache = {
  entries(): number {
    return measureTargets(getAgyHistoryTargets().existing).entries;
  },
  bytes(): number {
    return measureTargets(getAgyHistoryTargets().existing).bytes;
  },
  location(): string {
    const { existing, primary } = getAgyHistoryTargets();
    return existing.length > 0 ? existing.join(' · ') : primary;
  },
  clear(): number {
    return clearTargets(getAgyHistoryTargets().existing);
  },
};

export const codexCliHistoryCache = {
  entries(): number {
    return measureTargets(getCodexHistoryTargets().existing).entries;
  },
  bytes(): number {
    return measureTargets(getCodexHistoryTargets().existing).bytes;
  },
  location(): string {
    const { existing, primary } = getCodexHistoryTargets();
    return existing.length > 0 ? existing.join(' · ') : primary;
  },
  clear(): number {
    return clearTargets(getCodexHistoryTargets().existing);
  },
};
