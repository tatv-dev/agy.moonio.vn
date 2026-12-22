import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gitDecorations } from '../../client/src/lib/git-decorations.js';
import { getGitStatus } from '../src/projects/git.js';

test('status preserves names, reports new nested files, and scopes paths to the project', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agy-git-status-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  const project = path.join(root, 'project');
  await mkdir(path.join(project, 'nested'), { recursive: true });
  git('init', '-b', 'main');
  git('config', 'user.name', 'Tests');
  git('config', 'user.email', 'tests@example.test');
  await writeFile(path.join(project, 'old.txt'), 'unchanged');
  await writeFile(path.join(project, 'modified.txt'), 'original');
  git('add', '.');
  git('commit', '-m', 'Initial commit');
  git('mv', 'project/old.txt', 'project/renamed.txt');
  await writeFile(path.join(project, 'modified.txt'), 'updated');
  await writeFile(path.join(project, 'nested', 'tệp spaced.txt'), 'new');
  await writeFile(path.join(root, 'outside.txt'), 'not in the project');

  const status = await getGitStatus(project);
  assert.equal(status.branch, 'main');
  assert.deepEqual(status.files.map(f => [f.path, f.indexStatus + f.workTreeStatus]), [
    ['modified.txt', ' M'], ['renamed.txt', 'R '], ['nested/tệp spaced.txt', '??'],
  ]);
  const { files, folders } = gitDecorations(status.files);
  assert.equal(files.get('modified.txt')?.badge, 'M');
  assert.equal(files.get('renamed.txt')?.badge, 'R');
  assert.equal(files.get('nested/tệp spaced.txt')?.badge, 'U');
  assert.equal(folders.get('nested')?.badge, '•');
});

test('decoration prioritizes conflicts and indicates mixed staged/unstaged changes', () => {
  const { files, folders } = gitDecorations([
    { path: 'src/new.txt', indexStatus: 'A', workTreeStatus: 'M', staged: true, unstaged: true, untracked: false },
    { path: 'src/deep/conflict.txt', indexStatus: 'U', workTreeStatus: 'U', staged: true, unstaged: true, untracked: false },
    { path: 'src/gone.txt', indexStatus: ' ', workTreeStatus: 'D', staged: false, unstaged: true, untracked: false },
  ]);
  assert.equal(files.get('src/new.txt')?.label, 'Added (staged and unstaged)');
  assert.equal(files.get('src/gone.txt')?.badge, 'D');
  assert.equal(folders.get('src')?.kind, 'conflict');
  assert.equal(folders.get('src/deep')?.kind, 'conflict');
});
