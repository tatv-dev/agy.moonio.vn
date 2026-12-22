import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-import-test-')));
const root = path.join(scratch, 'home', 'owner', 'projects');
const project = path.join(root, 'example');
const anotherRoot = path.join(scratch, 'srv', 'projects');
const other = path.join(scratch, 'home', 'unrelated');
const unavailable = path.join(scratch, 'unavailable');
const alias = path.join(root, 'alias');
for (const folder of [project, anotherRoot, other]) fs.mkdirSync(folder, { recursive: true });
const createAlias = (link, target) => fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
createAlias(alias, other);
createAlias(unavailable, other);
process.env.ALLOWED_ROOTS = ` ${root}, ${anotherRoot}, ${root}, ${unavailable} `;
process.env.DB_PATH = path.join(scratch, 'test.db');
process.env.DB_ENCRYPTION_KEY = 'a'.repeat(64);
process.env.APP_MASTER_KEY = 'b'.repeat(64);
process.env.GITHUB_APP_CLIENT_ID = 'test-client';
process.env.GITHUB_APP_CLIENT_SECRET = 'test-secret';
process.env.GITHUB_APP_CALLBACK_URL = 'https://example.com/api/github/callback';
const { browseProjectFolders, requireProjectParent } = await import('../server/dist/projects/project-browser.js');
const { getAllowedRoots, assertPathInAllowedRoots } = await import('../server/dist/projects/fs-safe.js');
const { registerProjectRoutes } = await import('../server/dist/projects/routes.js');
const { registerGithubRoutes } = await import('../server/dist/projects/github.js');
const { getDb, closeDb } = await import('../server/dist/db/index.js');
const { hashToken } = await import('../server/dist/auth/crypto.js');
const { default: Fastify } = await import('fastify');
const { default: cookie } = await import('@fastify/cookie');

try {
  await test('picker lists configured roots across directories, not their parents or symlink aliases', () => {
    assert.deepEqual(browseProjectFolders(), { currentPath: null, parentPath: null, selectable: false, entries: [root, anotherRoot].map(path => ({ name: path, path })) });
    assert.deepEqual(browseProjectFolders(root).entries.map(e => e.name), ['example']);
    assert.equal(browseProjectFolders(root).parentPath, null);
    assert.equal(browseProjectFolders(project).parentPath, root);
    assert.equal(requireProjectParent(anotherRoot), anotherRoot);
    for (const denied of [path.dirname(root), other, alias, unavailable]) {
      assert.throws(() => browseProjectFolders(denied), { statusCode: 403 });
      assert.throws(() => requireProjectParent(denied), { statusCode: 403 });
    }
    assert.throws(() => assertPathInAllowedRoots(alias), { statusCode: 403 });
  });

  await test('env replaces old SQLite permissions; project APIs enforce a read-only allowlist', async t => {
    const app = Fastify();
    t.after(() => app.close());
    await app.register(cookie);
    await registerProjectRoutes(app);
    const db = getDb();
    db.exec('CREATE TABLE allowed_roots (id TEXT PRIMARY KEY, label TEXT NOT NULL, path TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL)');
    db.prepare('INSERT INTO allowed_roots VALUES (?, ?, ?, ?)').run('legacy', 'Legacy', other, 0);
    db.prepare('INSERT INTO projects (id, name, root_path, created_at) VALUES (?, ?, ?, ?)').run('legacy-project', 'Legacy project', other, 0);
    db.prepare('INSERT INTO users (id, username, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('roots-user', 'roots-test', 'unused', 'admin', 0, 0);
    const token = 'roots-admin-session-test';
    db.prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)').run('roots-session', 'roots-user', hashToken(token), Date.now() + 60_000, 0);
    const inject = (url, method = 'GET', payload) => app.inject({ url, method, payload, headers: { cookie: `agy_session=${token}` } });

    assert.equal((await app.inject('/api/roots')).statusCode, 401);
    const response = await inject('/api/roots');
    assert.equal(response.statusCode, 200, response.body);
    const listed = response.json().roots;
    assert.deepEqual(listed, getAllowedRoots());
    assert.deepEqual(listed.map(r => [r.path, r.exists]), [[root, true], [anotherRoot, true], [unavailable, false]]);
    assert.equal((await inject('/api/roots', 'POST', { path: other })).statusCode, 404);
    assert.equal((await inject('/api/roots/legacy', 'DELETE')).statusCode, 404);
    assert.equal((await inject(`/api/projects/browse?path=${encodeURIComponent(other)}`)).statusCode, 403);
    assert.equal((await inject('/api/projects', 'POST', { name: 'Denied', rootPath: other })).statusCode, 403);
    assert.equal((await inject('/api/projects/legacy-project/tree')).statusCode, 404);
    assert.equal((await inject('/api/projects', 'POST', { name: 'Example', rootPath: project })).statusCode, 200);
    assert.deepEqual((await inject('/api/projects')).json().projects.map(p => p.name), ['Example']);
    assert.equal(db.prepare('SELECT path FROM allowed_roots WHERE id = ?').get('legacy').path, other);
    assert.ok(db.prepare('SELECT id FROM projects WHERE id = ?').get('legacy-project'));
  });

  await test('creates and registers only a new child directory under an allowed real parent', async t => {
    const app = Fastify();
    t.after(() => app.close());
    await app.register(cookie);
    await registerProjectRoutes(app);
    const url = '/api/projects/new-folder';
    const headers = { cookie: 'agy_session=roots-admin-session-test' };
    const post = (parentPath, name, options) => app.inject({ method: 'POST', url, headers, payload: { parentPath, name, ...options } });
    assert.equal((await app.inject({ method: 'POST', url, payload: { parentPath: root, name: 'Anonymous' } })).statusCode, 401);
    for (const parent of [other, alias, unavailable]) assert.equal((await post(parent, 'Forbidden')).statusCode, 403);
    for (const invalid of ['../escape', 'nested/folder', 'nested\\folder', '.git', 'NUL.txt']) assert.equal((await post(root, invalid)).statusCode, 400);
    assert.equal((await post(root, 'example')).statusCode, 409);
    const created = await post(root, 'Dự án mới');
    assert.equal(created.statusCode, 201, created.body);
    const { project: added } = created.json();
    assert.equal(added.name, 'Dự án mới');
    assert.equal(added.root_path, path.join(root, 'Dự án mới'));
    assert.deepEqual(fs.readdirSync(added.root_path), []);
    assert.equal((await post(root, 'Dự án mới')).statusCode, 409);
    const listed = await app.inject({ url: '/api/projects', headers });
    assert.ok(listed.json().projects.some(entry => entry.id === added.id));
    const tree = await app.inject({ url: `/api/projects/${added.id}/tree`, headers });
    assert.deepEqual(tree.json().entries, []);

    const folderOnly = { registerProject: false };
    assert.equal((await post(alias, 'Folder only', folderOnly)).statusCode, 403);
    assert.equal((await post(root, '../escape', folderOnly)).statusCode, 400);
    const folder = await post(root, 'Folder only', folderOnly);
    assert.equal(folder.statusCode, 201, folder.body);
    const folderPath = path.join(root, 'Folder only');
    assert.deepEqual(folder.json(), { path: folderPath });
    assert.deepEqual(fs.readdirSync(folderPath), []);
    assert.ok(browseProjectFolders(root).entries.some((entry) => entry.path === folderPath));
    assert.equal(getDb().prepare('SELECT 1 FROM projects WHERE root_path = ?').get(folderPath), undefined);
    assert.equal((await post(root, 'Folder only', folderOnly)).statusCode, 409);
  });

  await test('empty allowlist grants no folders; invalid paths stop startup', () => {
    const source = `import { getAllowedRoots } from './server/dist/projects/fs-safe.js'; console.log(JSON.stringify(getAllowedRoots()));`;
    const run = value => spawnSync(process.execPath, ['--input-type=module', '-e', source], {
      cwd: new URL('..', import.meta.url), env: { ...process.env, ALLOWED_ROOTS: value }, encoding: 'utf8',
    });
    const empty = run('');
    assert.equal(empty.status, 0, empty.stderr);
    assert.deepEqual(JSON.parse(empty.stdout), []);
    for (const invalid of ['relative-projects', path.parse(scratch).root]) {
      const result = run(invalid);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /FATAL: ALLOWED_ROOTS/);
    }
  });

  await test('GitHub authorization is session-bound and lists installed repos', async t => {
    const app = Fastify();
    t.after(() => app.close());
    await app.register(cookie);
    await registerGithubRoutes(app);
    const now = Date.now();
    const db = getDb();
    db.prepare('INSERT INTO users (id, username, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('u', 'admin', 'unused', 'admin', now, now);
    for (const token of ['first-admin-session', 'other-admin-session']) {
      db.prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)').run(token, 'u', hashToken(token), now + 60_000, now);
    }
    const request = (url, token, method = 'GET') => app.inject({ method, url, headers: token ? { cookie: `agy_session=${token}` } : {} });
    assert.equal((await request('/api/github/status')).statusCode, 401);
    const token = 'first-admin-session';
    const start = await request('/api/github/connect', token);
    const redirect = new URL(start.headers.location);
    assert.equal(redirect.hostname, 'github.com');
    assert.equal(redirect.searchParams.get('code_challenge_method'), 'S256');
    const state = redirect.searchParams.get('state');
    const finish = `/api/github/callback?code=mock&state=${state}`;
    assert.equal((await request(finish, 'other-admin-session')).headers.location, '/?github=error');
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/login/oauth/access_token') {
        assert.equal(options.body.get('code'), 'mock');
        assert.ok(options.body.get('code_verifier'));
        return Response.json({ access_token: 'test_access', expires_in: 120 });
      }
      assert.equal(options.headers.Authorization, 'Bearer test_access');
      if (parsed.pathname === '/user') return Response.json({ login: 'tester' });
      if (parsed.pathname === '/user/installations') return Response.json({ installations: [{ id: 1 }] });
      assert.equal(parsed.pathname, '/user/installations/1/repositories');
      return Response.json({ repositories: [{ id: 2, full_name: 'team/project', private: true }] });
    });
    assert.equal((await request(finish, token)).headers.location, '/?github=connected');
    assert.equal((await request(finish, token)).headers.location, '/?github=error');
    assert.deepEqual((await request('/api/github/repos', token)).json().repos, [{ id: 2, fullName: 'team/project', name: 'project', private: true }]);
    assert.equal((await request('/api/github/repos', 'other-admin-session')).statusCode, 409);
    assert.equal((await request('/api/github/clone', token, 'POST')).statusCode, 404);
    await request('/api/github/connection', token, 'DELETE');
    assert.equal((await request('/api/github/repos', token)).statusCode, 409);
  });
} finally {
  closeDb();
  fs.rmSync(scratch, { recursive: true, force: true });
}
