import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { isWithinBase, toProjectRelative } from './fs-safe.js';

export const PROJECT_IGNORED_DIRS = new Set(['node_modules', '.git', '.next', 'dist', '__pycache__']);
export const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_RESULTS = 200;
const MAX_FILE_RESULTS = 60;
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
  mode: 'all' | 'files' | 'text';
  showHidden: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  useRegex?: boolean;
  include?: string;
  signal?: AbortSignal;
}

export interface ReplaceOptions {
  query: string;
  replacement: string;
  showHidden: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  useRegex?: boolean;
  include?: string;
  filePaths?: string[];
  signal?: AbortSignal;
}

export interface ReplaceResult {
  replacedCount: number;
  filesChanged: number;
  updatedFiles: string[];
  skippedFiles: number;
  limited: boolean;
  incomplete: boolean;
}

function buildSearchMatcher(
  query: string,
  { caseSensitive = false, wholeWord = false, useRegex = false }: { caseSensitive?: boolean; wholeWord?: boolean; useRegex?: boolean },
  global = false,
): RegExp {
  const flags = `${global ? 'g' : ''}${caseSensitive ? 'u' : 'iu'}${useRegex && global ? 'm' : ''}`;
  let source = useRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (wholeWord) source = `\\b(?:${source})\\b`;
  try {
    return new RegExp(source, flags);
  } catch (err) {
    throw new InvalidSearchQueryError(err instanceof Error ? err.message : 'Invalid regular expression');
  }
}

function buildIncludeMatcher(include?: string): ((relative: string) => boolean) | null {
  const raw = include?.trim();
  if (!raw) return null;
  const patterns = raw
    .split(',')
    .map((p) => p.trim().replace(/\\/g, '/'))
    .filter(Boolean);
  if (!patterns.length) return null;

  const matchers = patterns.map((pattern) => {
    if (pattern.includes('*') || pattern.includes('?')) {
      const hasSlash = pattern.includes('/');
      const escaped = pattern
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*/g, '.*')
        .replace(/\*/g, '[^/]*')
        .replace(/\?/g, '[^/]');
      const regex = new RegExp(hasSlash ? `^${escaped}$` : `(?:^|/)${escaped}$`, 'i');
      return (relative: string) => regex.test(relative);
    }
    const lower = pattern.toLowerCase();
    return (relative: string) => relative.toLowerCase().includes(lower);
  });

  return (relative: string) => matchers.some((fn) => fn(relative));
}

// The caller must pass the canonical root validated against ALLOWED_ROOTS.
export async function searchProject(
  root: string,
  { query, mode, showHidden, caseSensitive = false, wholeWord = false, useRegex = false, include, signal }: SearchOptions,
) {
  const fileResults: Array<{ path: string; isDir?: true }> = [];
  const textResults: Array<{ path: string; line: number; column: number; length: number; preview: string }> = [];
  const matcher = buildSearchMatcher(query, { caseSensitive, wholeWord, useRegex });
  const includeMatcher = buildIncludeMatcher(include);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const deadline = Date.now() + MAX_TIME_MS;
  const maxFileLimit = mode === 'files' ? MAX_RESULTS : MAX_FILE_RESULTS;
  let entries = 0;
  let bytes = 0;
  let filesLimited = false;
  let textLimited = false;
  let walkLimited = false;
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
      if (bytes + current.size > MAX_TOTAL_BYTES) { textLimited = true; return; }
      bytes += current.size;
      const buffer = Buffer.alloc(current.size);
      let offset = 0;
      while (offset < buffer.length) {
        if (outOfTime()) { walkLimited = true; return; }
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
      if (outOfTime()) { walkLimited = true; return; }
      const end = separator.index;
      const lineText = content.slice(start, end);
      const match = matcher.exec(lineText);
      if (match) {
        const firstNonSpace = lineText.search(/\S/);
        const baseStart = firstNonSpace >= 0 ? firstNonSpace : 0;
        const from = match.index > baseStart + 44 ? match.index - 44 : baseStart;
        const to = Math.min(lineText.length, Math.max(from + 200, match.index + match[0].length + 24));
        const preview = `${from > baseStart ? '…' : ''}${lineText.slice(from, to)}${to < lineText.length ? '…' : ''}`;
        textResults.push({ path: relative, line, column: match.index + 1, length: Math.max(1, match[0].length), preview });
        if (textResults.length >= MAX_RESULTS) { textLimited = true; return; }
      }
      if (!separator[0]) break;
      start = end + separator[0].length;
      line++;
    }
  }

  const shouldStop = () => {
    if (walkLimited || outOfTime()) return true;
    if (mode === 'files') return filesLimited;
    if (mode === 'text') return textLimited;
    return filesLimited && textLimited;
  };

  while (pending.length && !shouldStop()) {
    const dir = pending.pop()!;
    try {
      if (!(await isCanonical(dir)) || !(await lstat(dir)).isDirectory()) continue;
      const children = await opendir(dir);
      for await (const entry of children) {
        if (++entries > MAX_ENTRIES || outOfTime()) { walkLimited = true; break; }
        if (entry.isSymbolicLink() || (entry.isDirectory() && PROJECT_IGNORED_DIRS.has(entry.name))) continue;
        if (!showHidden && entry.name.startsWith('.') && entry.name !== '.env.example') continue;
        const absolute = path.join(dir, entry.name);
        const isDir = entry.isDirectory();
        if (isDir) pending.push(absolute);
        else if (!entry.isFile()) continue;
        const relative = toProjectRelative(root, absolute);
        if (includeMatcher && !includeMatcher(relative)) continue;

        if ((mode === 'files' || mode === 'all') && !filesLimited) {
          if (matcher.test(relative)) {
            fileResults.push(isDir ? { path: relative, isDir: true } : { path: relative });
            if (fileResults.length >= maxFileLimit) filesLimited = true;
          }
        }
        if ((mode === 'text' || mode === 'all') && !isDir && !textLimited) {
          try { await scanFile(absolute, relative); } catch { signal?.throwIfAborted(); incomplete = true; }
        }
        if (shouldStop()) break;
      }
    } catch (err) {
      signal?.throwIfAborted();
      if (dir === root) throw err;
      incomplete = true;
    }
  }

  signal?.throwIfAborted();
  fileResults.sort((a, b) => {
    const aBase = a.path.slice(a.path.lastIndexOf('/') + 1);
    const bBase = b.path.slice(b.path.lastIndexOf('/') + 1);
    const aNameHit = matcher.test(aBase) ? 0 : 1;
    const bNameHit = matcher.test(bBase) ? 0 : 1;
    return aNameHit - bNameHit || a.path.localeCompare(b.path);
  });
  textResults.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  const results: ProjectSearchResult[] = mode === 'files'
    ? fileResults
    : mode === 'text'
      ? textResults
      : [...fileResults, ...textResults];
  const limited = walkLimited || filesLimited || textLimited || pending.length > 0;
  return { results, limited, incomplete };
}

// The caller must pass the canonical root validated against ALLOWED_ROOTS.
export async function replaceInProject(
  root: string,
  {
    query,
    replacement,
    showHidden,
    caseSensitive = false,
    wholeWord = false,
    useRegex = false,
    include,
    filePaths,
    signal,
  }: ReplaceOptions,
): Promise<ReplaceResult> {
  const matcher = buildSearchMatcher(query, { caseSensitive, wholeWord, useRegex }, true);
  const includeMatcher = buildIncludeMatcher(include);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const deadline = Date.now() + MAX_TIME_MS;

  let entries = 0;
  let bytes = 0;
  let replacedCount = 0;
  let skippedFiles = 0;
  let limited = false;
  let incomplete = false;
  const updatedFiles: string[] = [];

  function outOfTime() {
    signal?.throwIfAborted();
    return Date.now() >= deadline;
  }

  async function isCanonical(target: string) {
    const resolved = await realpath(target);
    return isWithinBase(resolved, root) && path.relative(target, resolved) === '';
  }

  async function replaceFile(absolute: string, relative: string) {
    const stat = await lstat(absolute);
    if (!stat.isFile() || stat.size > MAX_READ_BYTES || !(await isCanonical(absolute))) {
      skippedFiles++;
      return;
    }

    const readHandle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    let content: string;
    try {
      const current = await readHandle.stat();
      if (
        !current.isFile() ||
        current.dev !== stat.dev ||
        current.ino !== stat.ino ||
        current.size > MAX_READ_BYTES ||
        !(await isCanonical(absolute))
      ) {
        skippedFiles++;
        return;
      }
      if (bytes + current.size > MAX_TOTAL_BYTES) {
        limited = true;
        return;
      }
      bytes += current.size;
      const buffer = Buffer.alloc(current.size);
      let offset = 0;
      while (offset < buffer.length) {
        if (outOfTime()) {
          limited = true;
          return;
        }
        const { bytesRead } = await readHandle.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      const data = buffer.subarray(0, offset);
      if (data.includes(0)) {
        skippedFiles++;
        return;
      }
      try {
        content = decoder.decode(data);
      } catch {
        skippedFiles++;
        return;
      }
    } finally {
      await readHandle.close();
    }

    let fileMatches = 0;
    let nextContent: string;
    if (useRegex) {
      matcher.lastIndex = 0;
      const matches = content.match(matcher);
      fileMatches = matches ? matches.length : 0;
      if (fileMatches === 0) return;
      matcher.lastIndex = 0;
      nextContent = content.replace(matcher, replacement);
    } else {
      matcher.lastIndex = 0;
      nextContent = content.replace(matcher, () => {
        fileMatches++;
        return replacement;
      });
    }

    if (fileMatches === 0 || nextContent === content) return;

    if (outOfTime()) {
      limited = true;
      return;
    }
    if (!(await isCanonical(absolute))) {
      skippedFiles++;
      return;
    }

    const writeHandle = await open(absolute, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const targetStat = await writeHandle.stat();
      if (
        !targetStat.isFile() ||
        targetStat.dev !== stat.dev ||
        targetStat.ino !== stat.ino ||
        !(await isCanonical(absolute))
      ) {
        skippedFiles++;
        return;
      }
      const payload = Buffer.from(nextContent, 'utf-8');
      await writeHandle.truncate(0);
      let written = 0;
      while (written < payload.length) {
        const res = await writeHandle.write(payload, written, payload.length - written, written);
        written += res.bytesWritten;
      }
    } finally {
      await writeHandle.close();
    }

    replacedCount += fileMatches;
    updatedFiles.push(relative);
  }

  if (filePaths && filePaths.length > 0) {
    const seen = new Set<string>();
    for (const relRaw of filePaths) {
      if (outOfTime()) {
        limited = true;
        break;
      }
      const cleaned = relRaw.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!cleaned || cleaned.includes('\0') || seen.has(cleaned)) continue;
      seen.add(cleaned);
      const absolute = path.resolve(root, cleaned);
      if (!isWithinBase(absolute, root)) {
        skippedFiles++;
        continue;
      }
      const relative = toProjectRelative(root, absolute);
      if (relative.split('/').some((seg) => PROJECT_IGNORED_DIRS.has(seg))) {
        skippedFiles++;
        continue;
      }
      try {
        await replaceFile(absolute, relative);
      } catch {
        signal?.throwIfAborted();
        incomplete = true;
      }
    }
  } else {
    const pending = [root];
    while (pending.length && !limited && !outOfTime()) {
      const dir = pending.pop()!;
      try {
        if (!(await isCanonical(dir)) || !(await lstat(dir)).isDirectory()) continue;
        const children = await opendir(dir);
        for await (const entry of children) {
          if (++entries > MAX_ENTRIES || outOfTime()) {
            limited = true;
            break;
          }
          if (entry.isSymbolicLink() || (entry.isDirectory() && PROJECT_IGNORED_DIRS.has(entry.name))) continue;
          if (!showHidden && entry.name.startsWith('.') && entry.name !== '.env.example') continue;
          const absolute = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            pending.push(absolute);
            continue;
          }
          if (!entry.isFile()) continue;
          const relative = toProjectRelative(root, absolute);
          if (includeMatcher && !includeMatcher(relative)) continue;
          try {
            await replaceFile(absolute, relative);
          } catch {
            signal?.throwIfAborted();
            incomplete = true;
          }
          if (limited) break;
        }
      } catch (err) {
        signal?.throwIfAborted();
        if (dir === root) throw err;
        incomplete = true;
      }
    }
    if (pending.length > 0) limited = true;
  }

  signal?.throwIfAborted();
  updatedFiles.sort((a, b) => a.localeCompare(b));
  return {
    replacedCount,
    filesChanged: updatedFiles.length,
    updatedFiles,
    skippedFiles,
    limited,
    incomplete,
  };
}
