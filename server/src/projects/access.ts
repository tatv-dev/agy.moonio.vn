import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AuthUser } from '../auth/session.js';
import { getDb } from '../db/index.js';
import { assertPathInAllowedRoots, isWithinBase, PathAccessError } from './fs-safe.js';

export function listUserProjectIds(userId: string): string[] {
  const rows = getDb()
    .prepare('SELECT project_id FROM user_project_access WHERE user_id = ? ORDER BY created_at ASC')
    .all(userId) as Array<{ project_id: string }>;
  return rows.map((r) => r.project_id);
}

export function listUserAllowedPaths(userId: string): string[] {
  const rows = getDb()
    .prepare('SELECT folder_path FROM user_allowed_paths WHERE user_id = ? ORDER BY created_at ASC')
    .all(userId) as Array<{ folder_path: string }>;
  return rows.map((r) => r.folder_path);
}

export function canUserAccessProject(
  user: Pick<AuthUser, 'id' | 'role'>,
  projectId: string,
  knownRootPath?: string,
): boolean {
  if (user.role === 'admin') return true;
  if (!projectId) return false;
  const db = getDb();
  const direct = db
    .prepare('SELECT 1 FROM user_project_access WHERE user_id = ? AND project_id = ?')
    .get(user.id, projectId);
  if (direct) return true;

  const allowedPaths = listUserAllowedPaths(user.id);
  if (allowedPaths.length === 0) return false;

  const rootPath = knownRootPath ?? (
    db.prepare('SELECT root_path FROM projects WHERE id = ?').get(projectId) as { root_path: string } | undefined
  )?.root_path;
  if (!rootPath) return false;

  let resolvedProject = rootPath;
  try {
    resolvedProject = fs.realpathSync(rootPath);
  } catch {
    // Fall back to stored path if directory is temporarily unavailable
  }

  return allowedPaths.some((allowed) => isWithinBase(resolvedProject, allowed) || isWithinBase(rootPath, allowed));
}

export function setUserProjectIds(userId: string, projectIds: string[]): string[] {
  const db = getDb();
  const uniqueIds = [...new Set(projectIds.filter((id) => typeof id === 'string' && id.trim().length > 0))];
  const now = Date.now();
  const existingProjects = uniqueIds.length
    ? (db
        .prepare(`SELECT id FROM projects WHERE id IN (${uniqueIds.map(() => '?').join(',')})`)
        .all(...uniqueIds) as Array<{ id: string }>)
        .map((r) => r.id)
    : [];

  db.transaction(() => {
    db.prepare('DELETE FROM user_project_access WHERE user_id = ?').run(userId);
    const insert = db.prepare('INSERT INTO user_project_access (user_id, project_id, created_at) VALUES (?, ?, ?)');
    for (const pid of existingProjects) {
      insert.run(userId, pid, now);
    }
  })();

  return existingProjects;
}

export function setUserAllowedPaths(userId: string, rawPaths: string[]): string[] {
  const db = getDb();
  const resolvedSet = new Set<string>();
  for (const raw of rawPaths) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) continue;
    const resolved = assertPathInAllowedRoots(trimmed);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new PathAccessError(`Folder does not exist: ${trimmed}`, 400);
    }
    resolvedSet.add(resolved);
  }

  const paths = [...resolvedSet];
  const now = Date.now();
  db.transaction(() => {
    db.prepare('DELETE FROM user_allowed_paths WHERE user_id = ?').run(userId);
    const insertPath = db.prepare('INSERT INTO user_allowed_paths (user_id, folder_path, created_at) VALUES (?, ?, ?)');
    const findProject = db.prepare('SELECT id FROM projects WHERE root_path = ?');
    const insertProject = db.prepare(
      'INSERT INTO projects (id, name, root_path, description, default_model, last_opened_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    for (const folderPath of paths) {
      insertPath.run(userId, folderPath, now);
      if (!findProject.get(folderPath)) {
        const name = path.basename(folderPath) || folderPath;
        insertProject.run(crypto.randomUUID(), name, folderPath, '', 'default', now, now);
      }
    }
  })();

  return paths;
}
