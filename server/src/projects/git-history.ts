import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execGit = promisify(execFile);
const fullHash = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const maxPaths = 2000;
const maxPathBytes = 4096;
const maxBlobBytes = 512 * 1024;
const maxTreeOutput = 4 * 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export class GitHistoryError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

export interface CommitFileChange {
  path: string;
  previousPath?: string;
  status: string;
  oldMode: string;
  newMode: string;
}

interface RawChange extends CommitFileChange {
  oldObject: string;
  newObject: string;
}

async function readGit(cwd: string, args: string[], maxBuffer: number, allowExitOne = false): Promise<Buffer> {
  try {
    const { stdout } = await execGit('git', [
      '--no-pager', '--no-replace-objects', '-c', 'core.fsmonitor=false', ...args,
    ], {
      cwd,
      encoding: 'buffer',
      maxBuffer,
      timeout: 8000,
      windowsHide: true,
      env: {
        ...process.env,
        GIT_OPTIONAL_LOCKS: '0',
        GIT_NO_LAZY_FETCH: '1',
        GIT_ALLOW_PROTOCOL: '',
        GIT_TERMINAL_PROMPT: '0',
      },
    });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: Buffer; code?: string | number; killed?: boolean };
    if (allowExitOne && e.code === 1) return Buffer.alloc(0);
    if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new GitHistoryError('This Git history result exceeds the preview size limit.', 413);
    }
    if (e.killed) throw new GitHistoryError('Reading Git history timed out.', 504);
    if (e.code === 'ENOENT') throw new GitHistoryError('Git CLI is not available.', 503);
    if (/dubious ownership/i.test(e.stderr?.toString() ?? '')) {
      throw new GitHistoryError('Git refused to read a repository with dubious ownership.', 403);
    }
    throw new GitHistoryError('Unable to read the requested Git history.', 422);
  }
}

// These are Git tree paths, not working-tree filesystem paths. Preserve exact
// spelling (including whitespace and pathspec syntax); only match listed entries.
function validTreePath(value: unknown): value is string {
  return typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= maxPathBytes
    && !value.includes('\0') && value.split('/').every(part => part && part !== '.' && part !== '..');
}

function decodeTreePath(value: Buffer): string | undefined {
  try {
    const name = utf8.decode(value);
    if (validTreePath(name)) return name;
  } catch { /* Git permits non-UTF-8 paths; never present a lossy spelling. */ }
  return undefined;
}

async function loadCommitChanges(projectRoot: string, hash: string) {
  if (typeof hash !== 'string' || !fullHash.test(hash)) {
    throw new GitHistoryError('A full Git commit hash is required.', 400);
  }

  // Do not expose sibling files from an enclosing repository when a project is
  // configured for a subdirectory. History is supported at the repository root.
  const prefix = await readGit(projectRoot, ['rev-parse', '--show-prefix'], 16 * 1024);
  if (prefix.toString().replace(/\r?\n$/, '') !== '') {
    throw new GitHistoryError('Open the Git repository root to inspect its commit history.', 400);
  }

  let verified: string;
  try {
    verified = (await readGit(projectRoot, ['rev-parse', '--verify', '--end-of-options', `${hash}^{commit}`], 1024)).toString().trim();
  } catch (err) {
    if (!(err instanceof GitHistoryError) || err.statusCode !== 422) throw err;
    throw new GitHistoryError('Commit not found.', 404);
  }
  if (verified !== hash) throw new GitHistoryError('Commit not found.', 404);

  // Object existence alone is insufficient: alternates or unreachable objects
  // must not expose history from outside this repository's referenced commits.
  const refs = await readGit(projectRoot, ['for-each-ref', '--count=1', '--format=1', `--contains=${hash}`], 1024);
  if (refs.length === 0) {
    // Detached HEAD is not included in for-each-ref.
    const headResult = await readGit(projectRoot, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], 1024, true);
    const head = headResult.toString().trim();
    if (!fullHash.test(head)) throw new GitHistoryError('Commit not found.', 404);
    try {
      await readGit(projectRoot, ['merge-base', '--is-ancestor', hash, head], 1024);
    } catch (err) {
      if (!(err instanceof GitHistoryError) || err.statusCode !== 422) throw err;
      throw new GitHistoryError('Commit not found.', 404);
    }
  }

  // Read the stored parent, even in a shallow repository: a missing parent must
  // not turn a non-root commit into an apparently all-added root commit.
  const commit = (await readGit(projectRoot, ['cat-file', 'commit', hash], 512 * 1024)).toString();
  const headerEnd = commit.indexOf('\n\n');
  if (headerEnd < 0) throw new GitHistoryError('Commit has an invalid header.', 422);
  const firstParent = commit.slice(0, headerEnd).split('\n').find(line => line.startsWith('parent '))?.slice(7) ?? null;
  if (firstParent !== null && !fullHash.test(firstParent)) {
    throw new GitHistoryError('Commit has an invalid first parent.', 422);
  }

  const raw = await readGit(projectRoot, [
    'diff-tree', '--raw', '-r', '-z', '--no-abbrev', '--no-commit-id',
    '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative', '--ignore-submodules=none', '-M', '-l1000',
    ...(firstParent ? [firstParent, hash] : ['--root', hash]), '--',
  ], maxTreeOutput);
  const changes: RawChange[] = [];
  let cursor = 0;
  let omitted = false;
  function field() {
    const end = raw.indexOf(0, cursor);
    if (end < 0) throw new GitHistoryError('Git returned an incomplete commit change list.', 422);
    const value = raw.subarray(cursor, end);
    cursor = end + 1;
    return value;
  }
  while (cursor < raw.length) {
    const match = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]+) ([0-9a-f]+) ([ADMTU]|[RC]\d{1,3}|M\d{1,3})$/.exec(field().toString('ascii'));
    if (!match || !fullHash.test(match[3]) || !fullHash.test(match[4])) {
      throw new GitHistoryError('Git returned an unsupported commit change record.', 422);
    }
    const [, oldMode, newMode, oldObject, newObject, code] = match;
    const status = code[0];
    const moved = status === 'R' || status === 'C';
    const from = decodeTreePath(field());
    const name = moved ? decodeTreePath(field()) : from;
    if (!name || !from) {
      omitted = true;
      continue;
    }
    changes.push({ path: name, ...(moved ? { previousPath: from } : {}), status, oldMode, newMode, oldObject, newObject });
  }
  return { changes, parent: firstParent, omitted };
}

function publicChange({ path, previousPath, status, oldMode, newMode }: RawChange): CommitFileChange {
  return { path, previousPath, status, oldMode, newMode };
}

export async function getGitCommitDetails(projectRoot: string, hash: string) {
  const { changes, parent, omitted } = await loadCommitChanges(projectRoot, hash);
  return { hash, parent, files: changes.slice(0, maxPaths).map(publicChange), omitted, truncated: changes.length > maxPaths };
}

async function readBlob(projectRoot: string, mode: string, object: string): Promise<{ text: string; binary?: true; tooLarge?: true }> {
  if (mode === '000000') return { text: '' };
  if (mode === '160000') return { text: `Subproject commit ${object}\n` };
  const size = Number((await readGit(projectRoot, ['cat-file', '-s', object], 1024)).toString().trim());
  if (!Number.isSafeInteger(size) || size < 0) throw new GitHistoryError('Git returned an invalid object size.', 422);
  if (size > maxBlobBytes) return { text: '', tooLarge: true };
  const blob = await readGit(projectRoot, ['cat-file', 'blob', object], maxBlobBytes);
  if (blob.includes(0)) return { text: '', binary: true };
  try {
    return { text: utf8.decode(blob) };
  } catch {
    return { text: '', binary: true };
  }
}

export async function getGitCommitFileDiff(projectRoot: string, hash: string, filePath: unknown) {
  if (!validTreePath(filePath)) throw new GitHistoryError('A valid commit file path is required.', 400);
  const { changes, parent } = await loadCommitChanges(projectRoot, hash);
  const change = changes.find(file => file.path === filePath);
  if (!change) throw new GitHistoryError('This file is not in the commit change list.', 404);

  // The raw record pairs the exact objects, including both sides of a rename.
  // Never pass untrusted paths as Git arguments or read the working tree.
  const [before, after] = await Promise.all([
    readBlob(projectRoot, change.oldMode, change.oldObject),
    readBlob(projectRoot, change.newMode, change.newObject),
  ]);
  const binary = Boolean(before.binary || after.binary);
  const tooLarge = Boolean(before.tooLarge || after.tooLarge);
  return {
    hash, parent, file: publicChange(change), binary, tooLarge,
    original: binary || tooLarge ? '' : before.text,
    modified: binary || tooLarge ? '' : after.text,
  };
}
