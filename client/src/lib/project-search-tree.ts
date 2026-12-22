import type { FileEntry, SearchLocation } from './types';

export type TextSearchMatch = SearchLocation & { path: string; preview: string };
export type SearchResult = { path: string; isDir?: true } | TextSearchMatch;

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

export function searchHighlightParts(text: string, query: string, start = 0) {
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!literal) return [{ text: text.slice(start), match: false }];
  const parts: { text: string; match: boolean }[] = [];
  let offset = start;
  for (const { 0: match, index } of text.matchAll(new RegExp(literal, 'giu'))) {
    const end = index + match.length;
    if (end <= start) continue;
    if (index > offset) parts.push({ text: text.slice(offset, index), match: false });
    parts.push({ text: text.slice(Math.max(start, index), end), match: true });
    offset = end;
  }
  if (offset < text.length) parts.push({ text: text.slice(offset), match: false });
  return parts;
}
