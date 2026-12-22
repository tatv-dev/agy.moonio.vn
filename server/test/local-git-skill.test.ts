import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  commitGitSkill, inspectGitSkill, matchesGitSkill, pushGitSkill, stagedGitSkillSummary, validateGitSkillSubject,
} from '../src/local/git-skill-repo.js';

function fixture(t: TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-git-skill-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'work');
  const remote = path.join(dir, 'local bare.git');
  fs.mkdirSync(root);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '--quiet', '-b', 'main');
  git('init', '--quiet', '--bare', remote);
  git('config', 'user.name', 'Git Skill Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', path.join(root, '.git', 'hooks'));
  const write = (name: string, contents: string) => fs.writeFileSync(path.join(root, name), contents);
  write('a.txt', 'initial');
  git('add', 'a.txt');
  git('commit', '-qm', 'Initial');
  git('remote', 'add', 'origin', remote);
  git('push', '--quiet', '-u', 'origin', 'HEAD:refs/heads/reviewed');
  return { root, remote, dir, git, write };
}

void test('commits only the reviewed staged tree and pushes the exact new commit to the named upstream', async t => {
  const { root, git, write, remote } = fixture(t);
  git('config', 'push.default', 'nothing');
  git('config', 'branch.main.pushRemote', 'unused');
  git('config', 'remote.origin.push', 'refs/heads/main:refs/heads/should-not-exist');
  write('a.txt', 'staged value');
  write('added.txt', 'new staged file');
  git('add', 'a.txt', 'added.txt');
  write('a.txt', 'unstaged value');
  write('untracked.txt', 'do not add');
  const preview = await inspectGitSkill(root);
  assert.equal(preview.branch, 'main');
  assert.equal(preview.upstream, 'origin/reviewed');
  assert.equal(preview.targetRef, 'refs/heads/reviewed');
  assert.deepEqual(await stagedGitSkillSummary(root, preview), { stagedCount: 2, added: 1, modified: 1, deleted: 0, typeChanged: 0, other: 0 });
  const subject = 'Update content; echo literal';
  const commit = await commitGitSkill(root, preview, subject, () => {});
  assert.equal(git('show', '-s', '--format=%s', commit), subject);
  assert.equal(git('show', `${commit}:a.txt`), 'staged value');
  assert.equal(git('status', '--porcelain'), 'M a.txt\n?? untracked.txt');
  await pushGitSkill(root, preview, commit, () => {});
  assert.equal(git('--git-dir', remote, 'for-each-ref', '--format=%(refname) %(objectname)'), `refs/heads/reviewed ${commit}`);
});

void test('rejects changed index and effective push URLs without advancing HEAD', async t => {
  const { dir, root, remote, git, write } = fixture(t);
  write('a.txt', 'preview');
  git('add', 'a.txt');
  const preview = await inspectGitSkill(root);
  write('a.txt', 'replacement');
  git('add', 'a.txt');
  await assert.rejects(commitGitSkill(root, preview, 'Update content', () => assert.fail('must not commit')), /changed after preview/);
  assert.equal(git('rev-parse', 'HEAD'), preview.head);

  const secondPreview = await inspectGitSkill(root);
  const alternate = path.join(dir, 'alternate.git');
  git('config', `url.${alternate}.pushInsteadOf`, remote);
  const rewritten = await inspectGitSkill(root);
  assert.equal(rewritten.upstream, secondPreview.upstream);
  assert.equal(rewritten.targetRef, secondPreview.targetRef);
  assert.equal(matchesGitSkill(secondPreview, rewritten), false);
  await assert.rejects(commitGitSkill(root, secondPreview, 'Update content', () => assert.fail('must not commit')), /changed after preview/);
  git('config', '--add', 'remote.origin.pushurl', alternate);
  git('config', '--add', 'remote.origin.pushurl', remote);
  await assert.rejects(inspectGitSkill(root), /exactly one push destination/);
  assert.equal(git('rev-parse', 'HEAD'), preview.head);
});

void test('declines non-root, unstaged, detached, merge-in-progress, and missing upstream states', async t => {
  const { root, git, write } = fixture(t);
  const child = path.join(root, 'nested');
  fs.mkdirSync(child);
  await assert.rejects(inspectGitSkill(child), /registered project root/);
  await assert.rejects(inspectGitSkill(root), /Stage at least one/);
  write('a.txt', 'staged');
  git('add', 'a.txt');
  git('checkout', '--quiet', '--detach');
  await assert.rejects(inspectGitSkill(root), /Check out a local branch/);
  git('checkout', '--quiet', 'main');
  fs.writeFileSync(path.join(root, '.git', 'MERGE_HEAD'), git('rev-parse', 'HEAD'));
  await assert.rejects(inspectGitSkill(root), /operation in progress/);
  fs.unlinkSync(path.join(root, '.git', 'MERGE_HEAD'));
  git('branch', '--unset-upstream');
  await assert.rejects(inspectGitSkill(root), /Configure a single named upstream/);
});

void test('reports a rejected non-fast-forward push without leaking the remote path or removing the local commit', async t => {
  const { root, git, write, remote } = fixture(t);
  const head = git('rev-parse', 'HEAD');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const concurrentCommit = git('commit-tree', tree, '-p', head, '-m', 'Concurrent upstream change');
  git('push', '--quiet', 'origin', `${concurrentCommit}:refs/heads/reviewed`);
  write('a.txt', 'local staged change');
  git('add', 'a.txt');
  const preview = await inspectGitSkill(root);
  const commit = await commitGitSkill(root, preview, 'Update content', () => {});
  await assert.rejects(pushGitSkill(root, preview, commit, () => {}), { message: 'Could not verify that the commit was pushed.' });
  assert.equal(git('rev-parse', 'HEAD'), commit);
  assert.equal(git('--git-dir', remote, 'rev-parse', 'refs/heads/reviewed'), concurrentCommit);
});

void test('validates model output as a short, plain, single-line subject', () => {
  assert.equal(validateGitSkillSubject('  Update files\n'), 'Update files');
  for (const invalid of ['', 'sub\nject', 'sub\u2028ject', 'a'.repeat(73), 'Visit https://example.invalid']) {
    assert.throws(() => validateGitSkillSubject(invalid), /valid one-line/);
  }
});

void test('routes bind confirmation to its owner and session, recheck permission, and consume it once', async t => {
  const { dir, root, git, write, remote } = fixture(t);
  const socketPath = process.platform === 'win32'
    ? `\\\\.\\pipe\\agy-git-skill-${path.basename(dir)}`
    : path.join(dir, 'model.sock');
  const env = {
    DB_PATH: path.join(dir, 'test.db'), ALLOWED_ROOTS: dir, DB_ENCRYPTION_KEY: '3'.repeat(64),
    APP_MASTER_KEY: '4'.repeat(64), LOCAL_INFERENCE_SOCKET: socketPath,
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const received: Array<{ modelId: string; prompt: string }> = [];
  const model = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/models') return res.end(JSON.stringify({ models: [{ id: 'first-model', name: 'First' }] }));
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    return res.end(JSON.stringify({ text: 'Update staged content' }));
  });
  const [{ default: Fastify }, { default: cookie }, { getDb, closeDb }, { hashToken }, { registerLocalGitSkillRoutes }] = await Promise.all([
    import('fastify'), import('@fastify/cookie'), import('../src/db/index.js'), import('../src/auth/crypto.js'), import('../src/local/git-skill.js'),
  ]);
  const app = Fastify();
  try {
    await new Promise<void>((resolve, reject) => { model.once('error', reject); model.listen(socketPath, resolve); });
    await app.register(cookie);
    registerLocalGitSkillRoutes(app);
    const db = getDb();
    const now = Date.now();
    const ownerToken = 'owner-test-token-for-git-skill';
    const otherToken = 'other-test-token-for-git-skill';
    for (const [user, token] of [['owner', ownerToken], ['other', otherToken]]) {
      db.prepare('INSERT INTO users (id, username, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(user, user, 'unused', 'viewer', now, now);
      db.prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(`auth-${user}`, user, hashToken(token), now + 60_000, now);
    }
    db.prepare('INSERT INTO projects (id, name, root_path, created_at) VALUES (?, ?, ?, ?)').run('project', 'Fixture', root, now);
    const grant = db.prepare('INSERT INTO user_project_access (user_id, project_id, created_at) VALUES (?, ?, ?)');
    grant.run('owner', 'project', now);
    for (const id of ['session', 'other-session']) {
      db.prepare('INSERT INTO agent_sessions (id, project_id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, 'project', 'owner', id, now, now);
    }
    const post = (kind: 'preview' | 'confirm', payload: object, session = 'session', token = ownerToken) => app.inject({
      method: 'POST', url: `/api/sessions/${session}/local-skills/commit-push/${kind}`,
      headers: { cookie: `agy_session=${token}` }, payload,
    });
    write('private-filename.txt', 'private staged contents');
    git('add', 'private-filename.txt');
    assert.equal((await post('preview', {}, 'session', otherToken)).statusCode, 404);
    const first = await post('preview', {});
    assert.equal(first.statusCode, 200, first.body);
    const { previewId } = first.json();
    assert.match(previewId, /^[a-f0-9]{64}$/);
    assert.equal(first.json().stagedCount, 1);
    assert.equal(received[0].modelId, 'first-model');
    assert.doesNotMatch(received[0].prompt, /private|reviewed|origin/);
    assert(!received[0].prompt.includes(remote));
    assert.equal((await post('confirm', { previewId }, 'other-session')).statusCode, 409);
    assert.equal((await post('confirm', { previewId }, 'session', otherToken)).statusCode, 409);
    db.prepare('DELETE FROM user_project_access WHERE user_id = ?').run('owner');
    assert.equal((await post('confirm', { previewId })).statusCode, 403);
    grant.run('owner', 'project', now);
    assert.equal((await post('confirm', { previewId })).statusCode, 409);

    const second = await post('preview', { modelId: 'explicit-model' });
    assert.equal(second.statusCode, 200, second.body);
    assert.equal(received[1].modelId, 'explicit-model');
    const attempts = await Promise.all([post('confirm', { previewId: second.json().previewId }), post('confirm', { previewId: second.json().previewId })]);
    assert.deepEqual(attempts.map(res => res.statusCode).sort(), [200, 409]);
    assert.deepEqual(attempts.find(res => res.statusCode === 200)?.json(), { committed: true, pushed: true, message: 'Committed and pushed.' });
    assert.equal(git('rev-list', '--count', 'HEAD'), '2');
    assert.deepEqual(db.prepare('SELECT action FROM audit_logs WHERE action LIKE ? ORDER BY rowid').all('local_git.%'), [
      { action: 'local_git.preview' }, { action: 'local_git.confirm_failed' }, { action: 'local_git.preview' },
      { action: 'local_git.commit' }, { action: 'local_git.push' },
    ]);
  } finally {
    await app.close();
    closeDb();
    await new Promise<void>(resolve => model.close(() => resolve()));
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
