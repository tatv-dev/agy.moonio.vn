import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

export class PathAccessError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 403) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function isWithinBase(target: string, base: string): boolean {
  const relative = path.relative(base, target);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

export function getAllowedRoots(): Array<{ id: string; label: string; path: string; exists: boolean }> {
  return config.allowedRoots.map((root) => {
    let active = false;
    try {
      const real = fs.realpathSync(root);
      // A configured directory that becomes a symlink must not grant access to its new target.
      active = path.relative(root, real) === '' && fs.statSync(real).isDirectory();
    } catch { /* Missing or not accessible to the service. */ }
    return { id: root, label: path.basename(root), path: root, exists: active };
  });
}

function resolveRealOrParent(targetPath: string): string {
  if (!path.isAbsolute(targetPath) || targetPath.includes('\0')) {
    throw new PathAccessError('Invalid absolute path', 400);
  }
  const missingSegments: string[] = [];
  let current = path.resolve(targetPath);
  for (;;) {
    try {
      // Unlike existsSync, lstat detects dangling links. Never treat one as a new path.
      fs.lstatSync(current);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new PathAccessError('Path is inaccessible');
      const parent = path.dirname(current);
      if (parent === current) throw new PathAccessError('Invalid path root', 400);
      missingSegments.unshift(path.basename(current));
      current = parent;
      continue;
    }
    try {
      return path.join(fs.realpathSync(current), ...missingSegments);
    } catch {
      throw new PathAccessError('Path is inaccessible');
    }
  }
}

function getRealRestScriptsDir(): string | null {
  try {
    const real = fs.realpathSync(config.restScriptsDir);
    return path.relative(config.restScriptsDir, real) === '' && fs.statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

export function assertPathInAllowedRoots(targetPath: string): string {
  if (!path.isAbsolute(targetPath) || targetPath.includes('\0')) {
    throw new PathAccessError('Invalid absolute path', 400);
  }
  const candidate = path.resolve(targetPath);
  const roots = getAllowedRoots().filter((r) => r.exists);
  const restDir = getRealRestScriptsDir();
  const allowedDirs = [...roots.map((r) => r.path), ...(restDir ? [restDir] : [])];
  if (!allowedDirs.some((dir) => isWithinBase(candidate, dir))) {
    throw new PathAccessError('Access denied: path is outside allowed directory partitions');
  }
  const resolved = resolveRealOrParent(targetPath);
  const allowed = allowedDirs.some((dir) => isWithinBase(resolved, dir));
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
  const restDir = getRealRestScriptsDir();
  const allowedDirs = [...roots.map((r) => r.path), ...(restDir ? [restDir] : [])];
  if (!allowedDirs.some((dir) => isWithinBase(resolved, dir))) {
    throw new PathAccessError('Access denied: path is outside allowed directory partitions', 403);
  }
  return resolved;
}

export function toProjectRelative(projectRoot: string, absPath: string): string {
  const rel = path.relative(projectRoot, absPath);
  return rel.split(path.sep).join('/');
}
