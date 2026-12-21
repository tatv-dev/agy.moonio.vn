import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../db/index.js';
import { isWithinBase } from '../projects/fs-safe.js';

export interface ProjectBackgroundProcess {
  pid: number;
  name: string;
  command: string;
  cwd: string;
  matchedBy: 'cwd' | 'cmdline';
}

export interface ProjectRunningSession {
  id: string;
  title: string;
  mode: string;
  updatedAt: number;
}

export interface ProjectTasksReport {
  projectPath: string;
  platform: string;
  checkedAt: number;
  count: number;
  processes: ProjectBackgroundProcess[];
  sessions: ProjectRunningSession[];
}

function normalizeTargetPaths(projectRoot: string): string[] {
  const candidates = new Set<string>();
  const add = (p: string) => {
    const cleaned = p.replace(/[/\\]+$/, '');
    if (cleaned) candidates.add(cleaned);
  };
  add(projectRoot);
  try {
    add(fs.realpathSync(projectRoot));
  } catch {
    // Ignore realpath errors
  }
  return [...candidates];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scanLinuxProc(targets: string[]): ProjectBackgroundProcess[] {
  if (process.platform !== 'linux' || !targets.length) return [];

  const cmdlinePatterns = targets.map(
    (target) => new RegExp(`(^|[\\s="'(:;,])${escapeRegExp(target)}($|[\\s"'/);:,])`),
  );

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync('/proc', { withFileTypes: true });
  } catch {
    return [];
  }

  const results: ProjectBackgroundProcess[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue;
    const pid = Number(entry.name);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;

    let cwd = '';
    try {
      cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
    } catch {
      // Unreadable / kernel thread
    }

    let command = '';
    let name = '';
    try {
      const raw = fs.readFileSync(`/proc/${pid}/cmdline`);
      const parts = raw
        .toString('utf8')
        .split('\0')
        .filter(Boolean);
      if (parts.length > 0) {
        command = parts.join(' ').trim();
        name = path.basename(parts[0]);
      }
    } catch {
      // Ignore unreadable cmdline
    }

    if (!command) continue;

    const cwdMatch = Boolean(cwd && targets.some((target) => isWithinBase(cwd, target)));
    const cmdMatch = !cwdMatch && cmdlinePatterns.some((re) => re.test(command));
    if (!cwdMatch && !cmdMatch) continue;

    results.push({
      pid,
      name: name || `pid-${pid}`,
      command: command.length > 300 ? `${command.slice(0, 300)}…` : command,
      cwd,
      matchedBy: cwdMatch ? 'cwd' : 'cmdline',
    });

    if (results.length >= 40) break;
  }

  return results;
}

export function inspectProjectTasks(projectId: string, projectRoot: string): ProjectTasksReport {
  const targets = normalizeTargetPaths(projectRoot);
  const processes = scanLinuxProc(targets);

  const db = getDb();
  const rows = db
    .prepare(
      "SELECT id, title, mode, updated_at FROM agent_sessions WHERE project_id = ? AND status = 'running' ORDER BY updated_at DESC",
    )
    .all(projectId) as Array<{ id: string; title: string; mode: string; updated_at: number }>;

  const sessions: ProjectRunningSession[] = rows.map((row) => ({
    id: row.id,
    title: row.title,
    mode: row.mode,
    updatedAt: row.updated_at,
  }));

  return {
    projectPath: targets[0] ?? projectRoot,
    platform: process.platform,
    checkedAt: Date.now(),
    count: processes.length + sessions.length,
    processes,
    sessions,
  };
}
