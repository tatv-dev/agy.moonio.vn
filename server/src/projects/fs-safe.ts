import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../db/index.js';

export class PathAccessError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 403) {
    super(message);
    this.statusCode = statusCode;
  }
}

function isWithinBase(target: string, base: string): boolean {
  const normTarget = process.platform === 'win32' ? target.toLowerCase() : target;
  const normBase = process.platform === 'win32' ? base.toLowerCase() : base;
  if (normTarget === normBase) return true;
  const prefix = normBase.endsWith(path.sep) ? normBase : normBase + path.sep;
  return normTarget.startsWith(prefix);
}

export function getAllowedRoots(): Array<{ id: string; label: string; path: string; exists: boolean }> {
  const db = getDb();
  const rows = db.prepare('SELECT id, label, path FROM allowed_roots ORDER BY label ASC').all() as Array<{
    id: string;
    label: string;
    path: string;
  }>;

  return rows.map((row) => {
    let resolved = path.resolve(row.path);
    let exists = false;
    try {
      if (fs.existsSync(resolved)) {
        resolved = fs.realpathSync(resolved);
        exists = fs.statSync(resolved).isDirectory();
      }
    } catch {
      exists = false;
    }
    return { id: row.id, label: row.label, path: resolved, exists };
  });
}

function resolveRealOrParent(targetPath: string): string {
  const abs = path.resolve(targetPath);
  if (fs.existsSync(abs)) {
    return fs.realpathSync(abs);
  }
  // Walk up to nearest existing ancestor so new file/dir creation still checks symlinks
  const missingSegments: string[] = [];
  let current = abs;
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) {
      throw new PathAccessError('Invalid path root', 400);
    }
    missingSegments.unshift(path.basename(current));
    current = parent;
  }
  const realBase = fs.realpathSync(current);
  return path.join(realBase, ...missingSegments);
}

export function assertPathInAllowedRoots(targetPath: string): string {
  const resolved = resolveRealOrParent(targetPath);
  const roots = getAllowedRoots().filter((r) => r.exists);
  const allowed = roots.some((r) => isWithinBase(resolved, r.path));
  if (!allowed) {
    throw new PathAccessError('Access denied: path is outside allowed directory partitions', 403);
  }
  return resolved;
}

export function assertPathInProject(projectRoot: string, relOrAbsPath: string): string {
  const realProjectRoot = assertPathInAllowedRoots(projectRoot);
  if (!fs.existsSync(realProjectRoot) || !fs.statSync(realProjectRoot).isDirectory()) {
    throw new PathAccessError('Project directory does not exist', 404);
  }

  const candidate = path.isAbsolute(relOrAbsPath)
    ? relOrAbsPath
    : path.resolve(realProjectRoot, relOrAbsPath);

  const resolved = resolveRealOrParent(candidate);
  if (!isWithinBase(resolved, realProjectRoot)) {
    throw new PathAccessError('Access denied: path escapes project workspace', 403);
  }
  // Also re-verify against allowed roots
  const roots = getAllowedRoots().filter((r) => r.exists);
  if (!roots.some((r) => isWithinBase(resolved, r.path))) {
    throw new PathAccessError('Access denied: path is outside allowed directory partitions', 403);
  }
  return resolved;
}

export function toProjectRelative(projectRoot: string, absPath: string): string {
  const rel = path.relative(projectRoot, absPath);
  return rel.split(path.sep).join('/');
}
