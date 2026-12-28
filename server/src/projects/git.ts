import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { assertPathInProject } from './fs-safe.js';

const execFileAsync = promisify(execFile);

export interface GitFileChange {
  path: string;
  indexStatus: string;
  workTreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
}

export type GitNonRepoReason = 'not_repo' | 'dubious_ownership' | 'git_unavailable' | 'permission_denied' | 'error';

export interface GitStatusResult {
  isRepo: boolean;
  branch: string;
  ahead: number;
  behind: number;
  files: GitFileChange[];
  reason?: GitNonRepoReason;
  error?: string;
}

export interface GitCommit {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  subject: string;
}

export interface GitRepoInfo {
  path: string;
  name: string;
}

export interface GitRepoSummary extends GitRepoInfo {
  status: GitStatusResult;
}

export interface GitReposResult {
  repos: GitRepoSummary[];
  error?: string;
}

const IGNORED_SCAN_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  'vendor',
  '.cache',
  'coverage',
  '.turbo',
  '.gradle',
  'Pods',
]);

export function resolveGitRepoRoot(projectRoot: string, repoRelPath?: string): string {
  const trimmed = repoRelPath?.trim();
  if (!trimmed || trimmed === '.') return projectRoot;
  return assertPathInProject(projectRoot, trimmed);
}

export async function discoverGitRepos(projectRoot: string, maxDepth = 3, maxRepos = 30): Promise<GitRepoInfo[]> {
  const found: GitRepoInfo[] = [];

  async function scan(dir: string, rel: string, depth: number): Promise<void> {
    if (found.length >= maxRepos) return;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    const hasGit = entries.some((entry) => entry.name === '.git');
    if (hasGit) {
      found.push({
        path: rel,
        name: path.basename(dir) || rel || 'root',
      });
    }

    if (depth >= maxDepth) return;

    const subdirs = entries
      .filter((entry) => entry.isDirectory() && !IGNORED_SCAN_DIRS.has(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const sub of subdirs) {
      if (found.length >= maxRepos) break;
      const nextRel = rel ? `${rel}/${sub.name}` : sub.name;
      await scan(path.join(dir, sub.name), nextRel, depth + 1);
    }
  }

  await scan(projectRoot, '', 0);
  return found;
}

export async function discoverGitReposWithStatus(projectRoot: string): Promise<GitReposResult> {
  const discovered = await discoverGitRepos(projectRoot);
  if (discovered.length === 0) {
    const rootStatus = await getGitStatus(projectRoot);
    if (rootStatus.isRepo) {
      return {
        repos: [{ path: '', name: path.basename(projectRoot) || 'root', status: rootStatus }],
      };
    }
    return { repos: [], ...(rootStatus.error ? { error: rootStatus.error } : {}) };
  }

  const repos = await Promise.all(
    discovered.map(async (repo) => {
      const repoRoot = resolveGitRepoRoot(projectRoot, repo.path);
      const status = await getGitStatus(repoRoot);
      return { ...repo, status };
    }),
  );

  return { repos };
}

async function runGit(cwd: string, args: string[], allowNonZero = false): Promise<{ stdout: string; stderr: string; code: number; spawnCode?: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    return { stdout, stderr, code: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number | string; message?: string };
    if (allowNonZero) {
      return {
        stdout: e.stdout ?? '',
        stderr: e.stderr ?? e.message ?? '',
        code: typeof e.code === 'number' ? e.code : 1,
        spawnCode: typeof e.code === 'string' ? e.code : undefined,
      };
    }
    throw new Error((e.stderr || e.message || 'Git command failed').trim());
  }
}

function classifyGitCheckFailure(spawnCode: string | undefined, stderr: string): { reason: GitNonRepoReason; error?: string } {
  if (spawnCode === 'ENOENT') {
    return {
      reason: 'git_unavailable',
      error: 'Git CLI is not installed or not in the service PATH.',
    };
  }
  if (/dubious ownership/i.test(stderr)) {
    return {
      reason: 'dubious_ownership',
      error: 'Git rejected this folder because it is owned by a different OS user (dubious ownership). Ensure the service user owns the folder or add this exact repository path to Git safe.directory for the service user.',
    };
  }
  if (spawnCode === 'EACCES' || spawnCode === 'EPERM' || /permission denied/i.test(stderr)) {
    return {
      reason: 'permission_denied',
      error: 'The service user does not have permission to access this Git repository.',
    };
  }
  if (/not a git repository/i.test(stderr)) {
    return { reason: 'not_repo' };
  }
  return {
    reason: 'error',
    error: 'Could not inspect Git repository status.',
  };
}

export async function getGitStatus(projectRoot: string): Promise<GitStatusResult> {
  const check = await runGit(projectRoot, ['rev-parse', '--is-inside-work-tree', '--show-prefix'], true);
  const newline = check.stdout.indexOf('\n');
  if (check.code !== 0 || newline < 0 || check.stdout.slice(0, newline).trim() !== 'true') {
    const { reason, error } = classifyGitCheckFailure(check.spawnCode, check.stderr);
    return { isRepo: false, branch: '', ahead: 0, behind: 0, files: [], reason, ...(error ? { error } : {}) };
  }

  // NUL-delimited porcelain preserves Unicode, whitespace and literal arrows in paths.
  const prefix = check.stdout.slice(newline + 1).replace(/\r?\n$/, '');
  const { stdout } = await runGit(projectRoot, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '-b', '--untracked-files=all', '--', '.']);
  const records = stdout.split('\0');

  let branch = 'HEAD';
  let ahead = 0;
  let behind = 0;
  const files: GitFileChange[] = [];

  for (let i = 0; i < records.length; i++) {
    const line = records[i];
    if (line.startsWith('## ')) {
      const header = line.slice(3);
      const bracketMatch = header.match(/\[(.*?)\]$/);
      if (bracketMatch) {
        const info = bracketMatch[1];
        const aMatch = info.match(/ahead (\d+)/);
        const bMatch = info.match(/behind (\d+)/);
        if (aMatch) ahead = Number(aMatch[1]);
        if (bMatch) behind = Number(bMatch[1]);
      }
      const branchPart = header.split('...')[0].replace(/^(?:No commits yet on |Initial commit on )/, '').trim();
      if (branchPart) branch = branchPart;
      continue;
    }

    if (line.length < 4) continue;
    const x = line[0];
    const y = line[1];
    const repoPath = line.slice(3);
    if (/[RC]/.test(x + y)) i++; // The next record is the original path; the first is the destination.
    if (!repoPath.startsWith(prefix)) continue;
    const filePath = repoPath.slice(prefix.length);
    if (!filePath) continue;

    const untracked = x === '?' && y === '?';
    const staged = !untracked && x !== ' ';
    const unstaged = untracked || y !== ' ';

    files.push({
      path: filePath,
      indexStatus: x,
      workTreeStatus: y,
      staged,
      unstaged,
      untracked,
    });
  }

  return { isRepo: true, branch, ahead, behind, files };
}

export async function getGitBranches(projectRoot: string): Promise<{ current: string; branches: string[] }> {
  const { stdout } = await runGit(projectRoot, ['branch', '--no-color']);
  let current = '';
  const branches: string[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('* ')) {
      const name = line.slice(2).trim();
      current = name;
      branches.push(name);
    } else {
      branches.push(line);
    }
  }
  return { current, branches };
}

export async function checkoutBranch(projectRoot: string, branch: string, create = false): Promise<void> {
  if (!/^[a-zA-Z0-9._/-]+$/.test(branch) || branch.includes('..')) {
    throw new Error('Invalid branch name');
  }
  const args = create ? ['checkout', '-b', branch] : ['checkout', branch];
  await runGit(projectRoot, args);
}

export async function stageFiles(projectRoot: string, paths?: string[]): Promise<void> {
  if (!paths || paths.length === 0) {
    await runGit(projectRoot, ['add', '-A']);
    return;
  }
  for (const p of paths) {
    assertPathInProject(projectRoot, p);
  }
  await runGit(projectRoot, ['add', '--', ...paths]);
}

export async function unstageFiles(projectRoot: string, paths?: string[]): Promise<void> {
  if (!paths || paths.length === 0) {
    await runGit(projectRoot, ['reset', 'HEAD']);
    return;
  }
  for (const p of paths) {
    assertPathInProject(projectRoot, p);
  }
  await runGit(projectRoot, ['reset', 'HEAD', '--', ...paths]);
}

export async function discardFiles(projectRoot: string, paths: string[]): Promise<void> {
  for (const p of paths) {
    assertPathInProject(projectRoot, p);
  }
  await runGit(projectRoot, ['checkout', '--', ...paths]);
}

export async function commitChanges(projectRoot: string, message: string): Promise<string> {
  const trimmed = message.trim();
  if (!trimmed) throw new Error('Commit message cannot be empty');
  const { stdout } = await runGit(projectRoot, ['commit', '-m', trimmed]);
  return stdout;
}

export async function pullRepo(projectRoot: string): Promise<string> {
  const { stdout, stderr } = await runGit(projectRoot, ['pull']);
  return [stdout, stderr].filter(Boolean).join('\n').trim();
}

export async function pushRepo(projectRoot: string): Promise<string> {
  const { stdout, stderr } = await runGit(projectRoot, ['push']);
  return [stdout, stderr].filter(Boolean).join('\n').trim();
}

export async function getGitDiff(
  projectRoot: string,
  relPath: string,
  staged: boolean,
): Promise<{ original: string; modified: string; patch: string }> {
  const absPath = assertPathInProject(projectRoot, relPath);
  const normalizedRel = path.relative(projectRoot, absPath).split(path.sep).join('/');

  const headRes = await runGit(projectRoot, ['show', `HEAD:${normalizedRel}`], true);
  const headContent = headRes.code === 0 ? headRes.stdout : '';

  const indexRes = await runGit(projectRoot, ['show', `:${normalizedRel}`], true);
  const indexContent = indexRes.code === 0 ? indexRes.stdout : '';

  let worktreeContent = '';
  if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
    worktreeContent = fs.readFileSync(absPath, 'utf8');
  }

  const diffArgs = staged
    ? ['diff', '--cached', '--', normalizedRel]
    : ['diff', '--', normalizedRel];
  const patchRes = await runGit(projectRoot, diffArgs, true);

  if (staged) {
    return {
      original: headContent,
      modified: indexContent,
      patch: patchRes.stdout,
    };
  }
  return {
    original: indexRes.code === 0 ? indexContent : headContent,
    modified: worktreeContent,
    patch: patchRes.stdout,
  };
}

export async function getGitLog(projectRoot: string, limit = 20): Promise<GitCommit[]> {
  const safeLimit = Math.max(1, Math.min(100, limit));
  const res = await runGit(
    projectRoot,
    ['log', `-${safeLimit}`, '--pretty=format:%H%x1f%h%x1f%an%x1f%ad%x1f%s', '--date=short'],
    true,
  );
  if (res.code !== 0 || !res.stdout.trim()) return [];
  return res.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash, shortHash, author, date, subject] = line.split('\x1f');
      return { hash, shortHash, author, date, subject };
    });
}
