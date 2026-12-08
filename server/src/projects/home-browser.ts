import fs from 'node:fs';
import path from 'node:path';
import { getAllowedRoots, PathAccessError } from './fs-safe.js';

const HOME_ROOT = '/home';

function contains(base: string, target: string): boolean {
  const relative = path.relative(base, target);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

export function browseProjectHome(input = HOME_ROOT, base = HOME_ROOT, allowed = getAllowedRoots()) {
  if (!path.isAbsolute(input) || input.includes('\0')) throw new PathAccessError('Invalid folder path', 400);
  const currentPath = path.resolve(input);
  const home = path.resolve(base);
  if (!contains(home, currentPath)) throw new PathAccessError('Select a folder under /home');
  const roots = allowed.filter(r => r.exists && r.path !== home && contains(home, r.path)).map(r => r.path);
  const selectable = roots.some(root => contains(root, currentPath));
  const entries = new Set<string>();
  if (selectable) {
    try {
      // Reject symlink aliases, including aliases to other allowed partitions.
      if (fs.realpathSync(currentPath) !== currentPath || !fs.statSync(currentPath).isDirectory()) {
        throw new PathAccessError('Folder is not selectable');
      }
      for (const child of fs.readdirSync(currentPath, { withFileTypes: true })) {
        if (child.isDirectory() && !child.name.startsWith('.')) entries.add(child.name);
      }
    } catch (err) {
      if (err instanceof PathAccessError) throw err;
      throw new PathAccessError('Folder is missing or inaccessible', 404);
    }
  } else {
    // Virtual ancestors expose only the branches leading to configured roots.
    for (const root of roots.filter(root => contains(currentPath, root))) {
      entries.add(path.relative(currentPath, root).split(path.sep)[0]);
    }
    if (currentPath !== home && !entries.size) throw new PathAccessError('Folder is not allowed');
  }
  return {
    currentPath: currentPath === home ? base : currentPath,
    parentPath: currentPath === home ? null : path.dirname(currentPath) === home ? base : path.dirname(currentPath),
    selectable,
    entries: [...entries].sort((a, b) => a.localeCompare(b)).map(name => ({ name, path: path.join(currentPath, name) })),
  };
}

export function requireProjectParent(input: string): string {
  const folder = browseProjectHome(input);
  if (!folder.selectable) throw new PathAccessError('Select a permitted project folder under /home');
  return folder.currentPath;
}
