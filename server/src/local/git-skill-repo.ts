import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const stateFiles = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD', 'rebase-apply', 'rebase-merge', 'sequencer', 'BISECT_START'];
const reviewHooks = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'post-index-change', 'reference-transaction', 'pre-push'];

export class GitSkillError extends Error {
  constructor(message: string, readonly statusCode = 409) { super(message); }
}

async function git(root: string, args: string[], message: string, timeout = 10_000, input?: string): Promise<string> {
  // Do not inherit alternate index/worktree/repository, config, or trace settings.
  // Retain inherited protocol restrictions, which can narrow access further.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^GIT_/i.test(key) || /^(?:GIT_ALLOW_PROTOCOL|GIT_PROTOCOL_FROM_USER)$/i.test(key),
  ));
  Object.assign(env, {
    GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GCM_INTERACTIVE: 'Never',
    GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1',
  });
  try {
    const pending = exec('git', ['-c', 'core.fsmonitor=false', '-c', 'credential.helper=', '-c', 'protocol.ext.allow=never', ...args], {
      cwd: root, env, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout,
    });
    if (input !== undefined) {
      pending.child.stdin?.on('error', () => {});
      pending.child.stdin?.end(input);
    }
    const { stdout } = await pending;
    return stdout.replace(/\r?\n$/, '');
  } catch {
    // Neither the original error (which includes argv) nor either Git stream may escape.
    throw new GitSkillError(message);
  }
}

function present(file: string): boolean {
  try { fs.lstatSync(file); return true; }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw new GitSkillError('Could not inspect Git repository state.');
  }
}

function inside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`);
}

async function repoState(root: string) {
  const raw = await git(root, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--absolute-git-dir', '--git-common-dir'], 'The project root is not a Git worktree.');
  const paths = raw.split(/\r?\n/);
  if (paths.length !== 3 || paths.some(p => !path.isAbsolute(p))) throw new GitSkillError('Could not verify the Git worktree.');
  let top: string, gitDir: string, commonDir: string;
  try { [top, gitDir, commonDir] = paths.map(p => fs.realpathSync(p)); }
  catch { throw new GitSkillError('Could not verify the Git worktree.'); }
  if (path.relative(root, top) !== '' || !inside(root, gitDir) || !inside(root, commonDir)) {
    throw new GitSkillError('The repository and its Git metadata must belong to the registered project root.');
  }
  if (stateFiles.some(file => present(path.join(gitDir, file)))) {
    throw new GitSkillError('Finish the Git operation in progress before using commit and push.');
  }
  return { gitDir, commonDir };
}

async function policy(root: string) {
  // This skill creates the exact reviewed tree. Do not skip configured local checks or signing;
  // use the regular Git workflow instead when one of those policies is installed.
  const hooks = await git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'hooks'], 'Could not inspect Git hooks.');
  if (!path.isAbsolute(hooks) || /[\r\n]/.test(hooks)) throw new GitSkillError('Could not inspect Git hooks.');
  if (reviewHooks.some(hook => present(path.join(hooks, hook)))) {
    throw new GitSkillError('This repository has local Git hooks. Use the regular Git workflow.');
  }
  const sign = await git(root, ['config', '--type=bool', '--default=false', '--get', 'commit.gpgsign'], 'Could not inspect commit signing settings.');
  if (sign !== 'false') throw new GitSkillError('This repository requires commit signing. Use the regular Git workflow.');
}

async function target(root: string, localRef: string) {
  const missing = 'Configure a single named upstream remote and branch before committing.';
  const upstreamData = await git(root, [
    'for-each-ref', '--format=%(refname)%00%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)', '--', localRef,
  ], missing);
  const fields = upstreamData.split('\n').map(line => line.split('\0')).find(parts => parts[0] === localRef);
  if (!fields || fields.length !== 4) throw new GitSkillError(missing);
  const [, upstream, remote, targetRef] = fields;
  if (!upstream || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(remote) || !targetRef.startsWith('refs/heads/')) {
    throw new GitSkillError(missing);
  }
  await git(root, ['check-ref-format', targetRef], missing);
  const transportPolicy = 'This remote uses custom Git transport settings. Use the regular Git workflow.';
  const settings = await Promise.all(['core.sshCommand', `remote.${remote}.vcs`, `remote.${remote}.receivepack`].map(key =>
    git(root, ['config', '--default=', '--get', key], transportPolicy),
  ));
  const pushSign = await git(root, ['config', '--default=false', '--get', 'push.gpgSign'], transportPolicy);
  if (settings.some(Boolean) || !/^(?:false|no|off|0)$/i.test(pushSign)) throw new GitSkillError(transportPolicy);
  const effectiveUrl = await git(root, ['remote', 'get-url', '--push', '--all', '--', remote], 'Could not resolve the upstream push destination.');
  if (!effectiveUrl || /[\x00-\x1f\x7f]/.test(effectiveUrl)) {
    throw new GitSkillError('The upstream remote must have exactly one push destination.');
  }
  // Git transports that can invoke arbitrary helpers (e.g. ext::) are not part of this skill.
  const scheme = /^([\w+.-]+):(?:\/\/|:)/.exec(effectiveUrl)?.[1];
  if (scheme && (!['file', 'http', 'https', 'ssh'].includes(scheme) || effectiveUrl.startsWith(`${scheme}::`))) {
    throw new GitSkillError('The upstream push transport is not supported.');
  }
  return { upstream, remote, targetRef, destination: createHash('sha256').update(effectiveUrl).digest('hex') };
}

export async function inspectGitSkill(root: string, beforeStage?: () => void) {
  const repository = await repoState(root);
  await policy(root);
  const localRef = await git(root, ['symbolic-ref', '--quiet', 'HEAD'], 'Check out a local branch before committing.');
  if (!localRef.startsWith('refs/heads/')) throw new GitSkillError('Check out a local branch before committing.');
  const head = await git(root, ['rev-parse', '--verify', `${localRef}^{commit}`], 'The checked-out branch must already have a commit.');
  const baseTree = await git(root, ['rev-parse', '--verify', `${head}^{tree}`], 'Could not read the current commit tree.');
  const pushTarget = await target(root, localRef);
  if (beforeStage) {
    const keys = await git(root, ['config', '--null', '--name-only', '--list'], 'Could not inspect Git filters.');
    const drivers = new Set(keys.split('\0').flatMap(key => /^filter\.(.+)\.(?:clean|process)$/i.exec(key)?.[1] ?? []));
    if (drivers.size) {
      const files = await git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], 'Could not inspect project files for Git filters.');
      const attrs = (await git(root, ['check-attr', '-z', '--stdin', 'filter'], 'Could not inspect Git filter attributes.', 10_000, files)).split('\0');
      if (attrs.some((value, i) => i % 3 === 2 && drivers.has(value))) {
        throw new GitSkillError('Project files use a Git clean filter. Use the regular Git workflow.');
      }
    }
    beforeStage();
    await git(root, ['add', '--', '.'], 'Could not stage project changes. Check the Git index and project files.');
  }
  const tree = await git(root, ['write-tree'], 'Resolve unmerged index entries before committing.');
  if (![head, baseTree, tree].every(value => oid.test(value))) throw new GitSkillError('Could not verify the staged Git tree.');
  if (tree === baseTree) throw new GitSkillError('No changes to commit.');
  return { ...repository, localRef, branch: localRef.slice('refs/heads/'.length), head, baseTree, tree, ...pushTarget };
}

export type GitSkillSnapshot = Awaited<ReturnType<typeof inspectGitSkill>>;

export function matchesGitSkill(expected: GitSkillSnapshot, current: GitSkillSnapshot): boolean {
  return (Object.keys(expected) as Array<keyof GitSkillSnapshot>).every(key => expected[key] === current[key]);
}

export async function stagedGitSkillSummary(root: string, snapshot: GitSkillSnapshot) {
  const output = await git(root, [
    'diff-tree', '--no-commit-id', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=none', '--name-status', '-r', '-z',
    snapshot.baseTree, snapshot.tree, '--',
  ], 'Could not summarize the staged files.');
  const records = output.split('\0');
  const counts = { added: 0, modified: 0, deleted: 0, typeChanged: 0, other: 0 };
  // Do not forward filenames (which can contain secrets or instructions) or any file contents.
  for (let i = 0; i + 1 < records.length; i += 2) {
    switch (records[i]) {
      case 'A': counts.added++; break;
      case 'M': counts.modified++; break;
      case 'D': counts.deleted++; break;
      case 'T': counts.typeChanged++; break;
      default: counts.other++;
    }
  }
  const stagedCount = Object.values(counts).reduce((sum, count) => sum + count, 0);
  if (!stagedCount) throw new GitSkillError('No changes to commit.');
  return { stagedCount, ...counts };
}

export async function gitSkillChangeContext(root: string, snapshot: GitSkillSnapshot): Promise<string> {
  const range = [snapshot.baseTree, snapshot.tree, '--'];
  const names = await git(root, ['diff-tree', '--no-commit-id', '--no-renames', '--name-only', '--diff-filter=ACMT', '-r', '-z', ...range], 'Could not inspect staged project files.');
  if (names.split('\0').some(file => {
    const name = file.split('/').at(-1) ?? '';
    return (/^\.env(?:\.|$)/i.test(name) && !/\.(?:example|sample|template)$/i.test(name)) ||
      /\.(?:pem|key|p12|pfx)$/i.test(name) || /^(?:\.npmrc|\.netrc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519))$/i.test(name);
  })) throw new GitSkillError('A staged file may contain credentials. Remove it from the changes or use the regular Git workflow.');

  const diffArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--ignore-submodules=none'];
  const stat = await git(root, [...diffArgs, '--stat', '--stat-count=14', ...range], 'Could not summarize project changes.');
  const patch = await git(root, [...diffArgs, '--unified=1', ...range], 'Could not read the diff sample.').catch(() => '');
  const excerpt = (value: string, limit: number) => new TextDecoder('utf-8').decode(Buffer.from(value.replace(/\0/g, '')).subarray(0, limit));
  return `Files:\n${excerpt(stat, 700)}\nPatch excerpt:\n${excerpt(patch, 2500)}`;
}

export function validateGitSkillSubject(raw: string): string {
  const subject = raw.trim();
  if (!subject || [...subject].length > 72 || /[\p{C}\p{Zl}\p{Zp}]/u.test(subject) || /\b[\w+.-]+:\/\//.test(subject)) {
    throw new GitSkillError('The local model did not return a valid one-line commit subject.', 502);
  }
  return subject;
}

export async function commitGitSkill(root: string, approved: GitSkillSnapshot, message: string, beforeWrite: () => void): Promise<string> {
  const stale = 'Git state changed before commit. Run the skill again.';
  if (!matchesGitSkill(approved, await inspectGitSkill(root))) throw new GitSkillError(stale);
  // Build from immutable reviewed objects; the worktree and live index cannot change this commit.
  const commit = await git(root, ['commit-tree', approved.tree, '-p', approved.head, '-m', validateGitSkillSubject(message)], 'Could not create the Git commit. Check the repository commit identity.');
  if (!oid.test(commit)) throw new GitSkillError('Could not verify the new Git commit.');
  if (!matchesGitSkill(approved, await inspectGitSkill(root))) throw new GitSkillError(stale);
  beforeWrite();
  // Compare-and-swap the explicit branch; never overwrite a change to its tip.
  await git(root, ['update-ref', '-m', 'commit: local commit and push', approved.localRef, commit, approved.head], 'Could not update the Git branch. Check Git status before retrying.');
  return commit;
}

export async function pushGitSkill(root: string, approved: GitSkillSnapshot, commit: string, beforePush: () => void): Promise<void> {
  const repo = await repoState(root);
  await policy(root);
  const headRef = await git(root, ['symbolic-ref', '--quiet', 'HEAD'], 'The checked-out branch changed before push.');
  const head = await git(root, ['rev-parse', '--verify', `${approved.localRef}^{commit}`], 'The local branch changed before push.');
  const destination = await target(root, approved.localRef);
  if (repo.gitDir !== approved.gitDir || repo.commonDir !== approved.commonDir || headRef !== approved.localRef || head !== commit ||
    destination.remote !== approved.remote || destination.targetRef !== approved.targetRef || destination.upstream !== approved.upstream || destination.destination !== approved.destination) {
    throw new GitSkillError('Git state or the push destination changed before push.');
  }
  beforePush();
  // No configured default refspec, follow-tags, mirror or submodule pushes. Push the exact commit.
  await git(root, [
    '-c', `remote.${approved.remote}.mirror=false`, 'push', '--porcelain', '--no-follow-tags', '--no-recurse-submodules',
    '--', approved.remote, `${commit}:${approved.targetRef}`,
  ], 'Could not verify that the commit was pushed.', 60_000);
}
