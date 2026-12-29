import type { FileEntry, SearchLocation } from './types';

export type TextSearchMatch = SearchLocation & { path: string; preview: string };
export type SearchResult = { path: string; isDir?: true } | TextSearchMatch;

export interface SearchMatchOptions {
  caseSensitive?: boolean;
  wholeWord?: boolean;
  useRegex?: boolean;
}

export interface FileMatchGroup {
  path: string;
  name: string;
  dir: string;
  isHidden: boolean;
  matches: TextSearchMatch[];
}

export function splitResultPath(fullPath: string): { name: string; dir: string; isHidden: boolean } {
  const sep = fullPath.lastIndexOf('/');
  const name = sep < 0 ? fullPath : fullPath.slice(sep + 1);
  const dir = sep < 0 ? '' : fullPath.slice(0, sep);
  const isHidden = fullPath.split('/').some((part) => part.startsWith('.'));
  return { name, dir, isHidden };
}

export function groupTextResultsByFile(results: SearchResult[]): FileMatchGroup[] {
  const byFile = new Map<string, FileMatchGroup>();
  for (const item of results) {
    if (!('line' in item)) continue;
    let group = byFile.get(item.path);
    if (!group) {
      const { name, dir, isHidden } = splitResultPath(item.path);
      group = { path: item.path, name, dir, isHidden, matches: [] };
      byFile.set(item.path, group);
    }
    group.matches.push(item);
  }
  const groups = [...byFile.values()];
  groups.sort((a, b) => a.path.localeCompare(b.path));
  for (const group of groups) {
    group.matches.sort((a, b) => a.line - b.line || a.column - b.column);
  }
  return groups;
}

export function buildSearchTree(results: SearchResult[]) {
  const nodes = new Map<string, FileEntry>();
  const matchedPaths = new Set<string>();
  const matches = new Map<string, TextSearchMatch[]>();
  const children = new Map<string, FileEntry[]>();
  for (const result of results) {
    matchedPaths.add(result.path);
    if ('line' in result) {
      const items = matches.get(result.path) ?? [];
      items.push(result);
      matches.set(result.path, items);
    }
    let path = result.path;
    let isDir = 'isDir' in result && Boolean(result.isDir);
    while (!nodes.has(path)) {
      const separator = path.lastIndexOf('/');
      const entry = { path, name: path.slice(separator + 1), isDir, size: 0 };
      nodes.set(path, entry);
      const parent = separator < 0 ? '' : path.slice(0, separator);
      const siblings = children.get(parent) ?? [];
      siblings.push(entry);
      children.set(parent, siblings);
      if (!parent) break;
      path = parent;
      isDir = true;
    }
  }
  for (const siblings of children.values()) {
    siblings.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
  }
  for (const lines of matches.values()) lines.sort((a, b) => a.line - b.line || a.column - b.column);
  return { children, matchedPaths, matches };
}

export function searchHighlightParts(
  text: string,
  query: string,
  start = 0,
  options: SearchMatchOptions = {},
) {
  if (!query) return [{ text: text.slice(start), match: false }];
  const { caseSensitive = false, wholeWord = false, useRegex = false } = options;
  let source = useRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (wholeWord) source = `\\b(?:${source})\\b`;
  let regex: RegExp;
  try {
    regex = new RegExp(source, caseSensitive ? 'gu' : 'giu');
  } catch {
    return [{ text: text.slice(start), match: false }];
  }

  const parts: { text: string; match: boolean }[] = [];
  let offset = start;
  for (const match of text.matchAll(regex)) {
    const raw = match[0];
    const index = match.index ?? 0;
    if (!raw.length) continue;
    const end = index + raw.length;
    if (end <= start) continue;
    if (index > offset) parts.push({ text: text.slice(offset, index), match: false });
    parts.push({ text: text.slice(Math.max(start, index), end), match: true });
    offset = end;
  }
  if (offset < text.length) parts.push({ text: text.slice(offset), match: false });
  return parts;
}
