import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { getGitCommitDetails, getGitCommitFileDiff, GitHistoryError } from '../src/projects/git-history.js';

function repo(t: TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agy-git-history-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'History Test');
  git('config', 'user.email', 'history@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  const write = (name: string, value: Buffer | string) => {
    const destination = path.join(root, name);
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, value);
  };
  const commit = (subject: string) => {
    git('add', '-A');
    git('commit', '-qm', subject);
    return git('rev-parse', 'HEAD');
  };
  return { root, git, write, commit };
}

const status = (statusCode: number) => (e: unknown) => e instanceof GitHistoryError && e.statusCode === statusCode;

void test('root, modified, deleted, and renamed files are read from the exact commit objects', async t => {
  const { root, write, commit } = repo(t);
  write('nested/[literal].txt', '\uFEFFbefore\r\nsecond line\r\n');
  write('nested/l.txt', 'unrelated\n');
  write('delete.txt', 'deleted\n');
  write('move.txt', 'many unchanged lines for rename matching\n'.repeat(20));
  const first = commit('first');
  write('nested/[literal].txt', 'after\n');
  rmSync(path.join(root, 'delete.txt'));
  renameSync(path.join(root, 'move.txt'), path.join(root, 'nested', 'moved.txt'));
  write('nested/moved.txt', 'many unchanged lines for rename matching\n'.repeat(20) + 'appended\n');
  const second = commit('second');
  write('nested/[literal].txt', 'not committed\n');
  write('delete.txt', 'working tree only\n');
  write('nested/moved.txt', 'not the committed rename\n');

  const details = await getGitCommitDetails(root, first);
  assert.equal(details.parent, null);
  assert.equal(details.files.length, 4);
  assert(details.files.every(f => f.status === 'A'));
  const rootDiff = await getGitCommitFileDiff(root, first, 'nested/[literal].txt');
  assert.equal(rootDiff.original, '');
  assert.equal(rootDiff.modified, '\uFEFFbefore\r\nsecond line\r\n');

  const changes = await getGitCommitDetails(root, second);
  assert.equal(changes.parent, first);
  assert.deepEqual(changes.files.map(f => [f.path, f.status, f.previousPath]), [
    ['delete.txt', 'D', undefined], ['nested/[literal].txt', 'M', undefined], ['nested/moved.txt', 'R', 'move.txt'],
  ]);
  const literal = await getGitCommitFileDiff(root, second, 'nested/[literal].txt');
  assert.equal(literal.original, rootDiff.modified);
  assert.equal(literal.modified, 'after\n');
  const deleted = await getGitCommitFileDiff(root, second, 'delete.txt');
  assert.equal(deleted.original, 'deleted\n');
  assert.equal(deleted.modified, '');
  const renamed = await getGitCommitFileDiff(root, second, 'nested/moved.txt');
  assert.equal(renamed.file.previousPath, 'move.txt');
  assert.equal(renamed.modified, renamed.original + 'appended\n');
  assert(!renamed.original.includes('appended'));
  await assert.rejects(getGitCommitFileDiff(root, second, 'nested/l.txt'), status(404));
  await assert.rejects(getGitCommitFileDiff(root, second, 'move.txt'), status(404));
});

void test('merge changes are relative only to the stored first parent', async t => {
  const { root, git, write, commit } = repo(t);
  write('base', 'base');
  commit('base');
  git('checkout', '-qb', 'side');
  write('side', 'side');
  commit('side');
  git('checkout', '-q', 'main');
  write('main', 'main');
  const firstParent = commit('main');
  git('merge', '--no-ff', '--no-edit', 'side');
  const merge = git('rev-parse', 'HEAD');
  const changes = await getGitCommitDetails(root, merge);
  assert.equal(changes.parent, firstParent);
  assert.deepEqual(changes.files.map(file => file.path), ['side']);
  const diff = await getGitCommitFileDiff(root, merge, 'side');
  assert.equal(diff.original, '');
  assert.equal(diff.modified, 'side');
});

void test('untrusted path inputs cannot request arbitrary content and refs are not accepted', async t => {
  const { root, git, write, commit } = repo(t);
  write('nested/ literal space .txt', 'content');
  const hash = commit('file');
  for (const value of ['HEAD', '--all', hash.slice(0, 7), `${hash}^`, `${hash}\n`]) {
    await assert.rejects(getGitCommitDetails(root, value), status(400));
  }
  await assert.rejects(getGitCommitDetails(root, '0'.repeat(hash.length)), status(404));
  await assert.rejects(getGitCommitDetails(root, git('rev-parse', 'HEAD^{tree}')), status(404));
  for (const value of [undefined, ['nested/ literal space .txt'], '../file', '/absolute', 'nested/../file', 'nested//file', '\0']) {
    await assert.rejects(getGitCommitFileDiff(root, hash, value), status(400));
  }
  await assert.rejects(getGitCommitFileDiff(root, hash, ':(glob)**'), status(404));
  await assert.rejects(getGitCommitDetails(path.join(root, 'nested'), hash), status(400));
  const diff = await getGitCommitFileDiff(root, hash, 'nested/ literal space .txt');
  assert.equal(diff.modified, 'content');
});

void test('binary data is not decoded and large blobs are not included in previews', async t => {
  const { root, write, commit } = repo(t);
  write('with-null.bin', Buffer.from([0, 4, 8]));
  write('invalid.bin', Buffer.from([255, 1, 255]));
  write('large.txt', 'a'.repeat(512 * 1024 + 1));
  const hash = commit('blob limits');
  for (const name of ['with-null.bin', 'invalid.bin']) {
    const diff = await getGitCommitFileDiff(root, hash, name);
    assert.equal(diff.binary, true);
    assert.equal(diff.modified, '');
  }
  const large = await getGitCommitFileDiff(root, hash, 'large.txt');
  assert.equal(large.tooLarge, true);
  assert.equal(large.modified, '');
});

void test('history is limited to ref-reachable commits and supports detached HEAD', async t => {
  const { root, git, write, commit } = repo(t);
  write('base', 'base');
  const main = commit('main');
  git('checkout', '--detach', main);
  write('hidden', 'detached');
  const detached = commit('detached');
  const detachedDiff = await getGitCommitFileDiff(root, detached, 'hidden');
  assert.equal(detachedDiff.modified, 'detached');
  git('checkout', 'main');
  await assert.rejects(getGitCommitDetails(root, detached), status(404));
  await assert.rejects(getGitCommitFileDiff(root, detached, 'hidden'), status(404));
  git('branch', 'another-branch', detached);
  assert.equal((await getGitCommitDetails(root, detached)).parent, main);
});
