import fs from 'node:fs';
import path from 'node:path';
import { getAllowedRoots, isWithinBase, PathAccessError } from './fs-safe.js';

type FolderView = {
  currentPath: string | null;
  parentPath: string | null;
  selectable: boolean;
  entries: { name: string; path: string }[];
};

function resolveProjectFolder(input: string, roots: string[]): string {
  if (!path.isAbsolute(input) || input.includes('\0')) throw new PathAccessError('Invalid folder path', 400);
  const folder = path.resolve(input);
  if (!roots.some(root => isWithinBase(folder, root))) throw new PathAccessError('Folder is not allowed');
  try {
    // Do not traverse symlink aliases, even between two allowed roots.
    const real = fs.realpathSync(folder);
    if (path.relative(folder, real) !== '') throw new PathAccessError('Folder is not selectable');
    if (!fs.statSync(real).isDirectory()) throw new PathAccessError('Folder not found', 404);
    return real;
  } catch (err) {
    if (err instanceof PathAccessError) throw err;
    throw new PathAccessError('Folder is missing or inaccessible', 404);
  }
}

export function browseProjectFolders(input?: string): FolderView {
  const roots = getAllowedRoots().filter(root => root.exists).map(root => root.path);
  if (input === undefined) {
    return { currentPath: null, parentPath: null, selectable: false, entries: roots.map(root => ({ name: root, path: root })) };
  }
  const folder = resolveProjectFolder(input, roots);
  try {
    const parent = path.dirname(folder);
    const entries = fs.readdirSync(folder, { withFileTypes: true })
      .filter(child => child.isDirectory() && !child.name.startsWith('.'))
      .map(child => ({ name: child.name, path: path.join(folder, child.name) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { currentPath: folder, parentPath: roots.some(root => isWithinBase(parent, root)) ? parent : null, selectable: true, entries };
  } catch {
    throw new PathAccessError('Folder is inaccessible', 403);
  }
}

export function requireProjectParent(input: string): string {
  return resolveProjectFolder(input, getAllowedRoots().filter(root => root.exists).map(root => root.path));
}
