import { listAgyProfiles } from '../antigravity/agy-profiles.js';
import { profileHome, type CodexProfile } from '../codex/profiles.js';
import { getDb } from '../db/index.js';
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

function getAgyHistoryTargets() {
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
  const names = new Map(listAgyProfiles().map(p => [p.id, p.name]));
  return homeRoots.map(root => {
    const label = profileHomes.includes(root) ? names.get(path.basename(root)) ?? path.basename(root)
      : root === (runAsHome || os.homedir()) ? 'Default (HOME)' : root === config.workspaceRoot ? 'Workspace' : 'Service HOME';
    const paths = ['antigravity-cli', 'antigravity'].flatMap(dir =>
      ['brain', 'conversations', 'implicit'].map(name => path.join(root, '.gemini', dir, name)));
    paths.push(path.join(root, '.gemini', 'tmp'));
    return historyGroup('AGY CLI', root, label, paths);
  });
}

function getCodexHistoryTargets() {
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
  const profiles = getDb().prepare('SELECT id, name FROM codex_profiles').all() as Pick<CodexProfile, 'id' | 'name'>[];
  const names = new Map(profiles.map(p => [path.resolve(profileHome(p.id)), p.name]));
  const codexHomes = dedupePaths([
    path.resolve(config.codex.home), ...names.keys(),
    ...extraHomes,
    runAsHome ? path.join(runAsHome, '.codex') : null,
    path.join(os.homedir(), '.codex'),
    path.join(config.workspaceRoot, '.codex'),
  ]);

  return codexHomes.map(home => {
    const label = names.get(home) ?? (home === path.resolve(config.codex.home) ? 'Default'
      : home === path.join(config.workspaceRoot, '.codex') ? 'Workspace'
      : path.basename(home) === '.codex' ? 'HOME (' + path.basename(path.dirname(home)) + ')' : path.basename(home));
    return historyGroup('Codex CLI', home, label,
      ['sessions', 'archived_sessions', 'log', 'logs', 'history.jsonl'].map(name => path.join(home, name)));
  });
}

function historyGroup(provider: string, home: string, label: string, paths: string[]) {
  const locations = paths.filter(target => {
    try {
      return fs.realpathSync(target) === path.resolve(target);
    } catch { return false; }
  });
  return {
    id: provider + ':' + home, provider, label, locations,
    measure: () => measureTargets(locations),
    clear: () => clearTargets(locations),
  };
}

export function historyCaches() {
  return [...getAgyHistoryTargets(), ...getCodexHistoryTargets()].filter(group => group.locations.length);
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
