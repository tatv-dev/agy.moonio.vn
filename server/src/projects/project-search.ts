import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { isWithinBase, toProjectRelative } from './fs-safe.js';

export const PROJECT_IGNORED_DIRS = new Set(['node_modules', '.git', '.next', 'dist', '__pycache__']);
export const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_RESULTS = 200;
const MAX_ENTRIES = 30_000;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_TIME_MS = 5000;

export type ProjectSearchResult =
  | { path: string; isDir?: true }
  | { path: string; line: number; column: number; length: number; preview: string };

export class InvalidSearchQueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidSearchQueryError';
  }
}

interface SearchOptions {
  query: string;
  mode: 'files' | 'text';
  showHidden: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  useRegex?: boolean;
  signal?: AbortSignal;
}

// The caller must pass the canonical root validated against ALLOWED_ROOTS.
export async function searchProject(
  root: string,
  { query, mode, showHidden, caseSensitive = false, wholeWord = false, useRegex = false, signal }: SearchOptions,
) {
  const results: ProjectSearchResult[] = [];
  const flags = caseSensitive ? 'u' : 'iu';
  let source = useRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (wholeWord) source = `\\b(?:${source})\\b`;
  let matcher: RegExp;
  try {
    matcher = new RegExp(source, flags);
  } catch (err) {
    throw new InvalidSearchQueryError(err instanceof Error ? err.message : 'Invalid regular expression');
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const deadline = Date.now() + MAX_TIME_MS;
  let entries = 0;
  let bytes = 0;
  let limited = false;
  let incomplete = false;
  const pending = [root];

  function outOfTime() {
    signal?.throwIfAborted();
    return Date.now() >= deadline;
  }

  async function isCanonical(target: string) {
    const resolved = await realpath(target);
    return isWithinBase(resolved, root) && path.relative(target, resolved) === '';
  }

  async function scanFile(absolute: string, relative: string) {
    const stat = await lstat(absolute);
    if (!stat.isFile() || stat.size > MAX_READ_BYTES || !(await isCanonical(absolute))) return;
    const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    let content: string;
    try {
      const current = await handle.stat();
      if (!current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino ||
          current.size > MAX_READ_BYTES || !(await isCanonical(absolute))) return;
      if (bytes + current.size > MAX_TOTAL_BYTES) { limited = true; return; }
      bytes += current.size;
      const buffer = Buffer.alloc(current.size);
      let offset = 0;
      while (offset < buffer.length) {
        if (outOfTime()) { limited = true; return; }
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      const data = buffer.subarray(0, offset);
      if (data.includes(0)) return;
      try { content = decoder.decode(data); } catch { return; }
    } finally {
      await handle.close();
    }

    let start = 0;
    let line = 1;
    // Monaco treats CRLF, LF and CR as line breaks; retain UTF-16 offsets for columns.
    for (const separator of content.matchAll(/\r\n|\n|\r|$/g)) {
      if (outOfTime()) { limited = true; return; }
      const end = separator.index;
      const lineText = content.slice(start, end);
      const match = matcher.exec(lineText);
      if (match) {
        const firstNonSpace = lineText.search(/\S/);
        const baseStart = firstNonSpace >= 0 ? firstNonSpace : 0;
        const from = match.index > baseStart + 44 ? match.index - 44 : baseStart;
        const to = Math.min(lineText.length, Math.max(from + 200, match.index + match[0].length + 24));
        const preview = `${from > baseStart ? '…' : ''}${lineText.slice(from, to)}${to < lineText.length ? '…' : ''}`;
        results.push({ path: relative, line, column: match.index + 1, length: Math.max(1, match[0].length), preview });
        if (results.length >= MAX_RESULTS) { limited = true; return; }
      }
      if (!separator[0]) break;
      start = end + separator[0].length;
      line++;
    }
  }

  while (pending.length && !limited && !outOfTime()) {
    const dir = pending.pop()!;
    try {
      if (!(await isCanonical(dir)) || !(await lstat(dir)).isDirectory()) continue;
      const children = await opendir(dir);
      for await (const entry of children) {
        if (++entries > MAX_ENTRIES || outOfTime()) { limited = true; break; }
        if (entry.isSymbolicLink() || (entry.isDirectory() && PROJECT_IGNORED_DIRS.has(entry.name))) continue;
        if (!showHidden && entry.name.startsWith('.') && entry.name !== '.env.example') continue;
        const absolute = path.join(dir, entry.name);
        const isDir = entry.isDirectory();
        if (isDir) pending.push(absolute);
        else if (!entry.isFile()) continue;
        const relative = toProjectRelative(root, absolute);
        if (mode === 'files') {
          if (matcher.test(relative)) results.push(isDir ? { path: relative, isDir: true } : { path: relative });
          if (results.length >= MAX_RESULTS) { limited = true; break; }
        } else if (!isDir) {
          try { await scanFile(absolute, relative); } catch { signal?.throwIfAborted(); incomplete = true; }
          if (limited) break;
        }
      }
    } catch (err) {
      signal?.throwIfAborted();
      if (dir === root) throw err;
      incomplete = true;
    }
  }

  signal?.throwIfAborted();
  results.sort((a, b) => a.path.localeCompare(b.path) || ('line' in a && 'line' in b ? a.line - b.line : 0));
  return { results, limited: limited || pending.length > 0, incomplete };
}
