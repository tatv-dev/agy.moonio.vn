import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-import-test-')));
process.env.DB_PATH = path.join(scratch, 'test.db');
process.env.DB_ENCRYPTION_KEY = 'a'.repeat(64);
process.env.APP_MASTER_KEY = 'b'.repeat(64);
process.env.GITHUB_APP_CLIENT_ID = 'test-client';
process.env.GITHUB_APP_CLIENT_SECRET = 'test-secret';
process.env.GITHUB_APP_CALLBACK_URL = 'https://example.com/api/github/callback';
const { browseProjectHome } = await import('../server/dist/projects/home-browser.js');
const { registerGithubRoutes } = await import('../server/dist/projects/github.js');
const { getDb, closeDb } = await import('../server/dist/db/index.js');
const { hashToken } = await import('../server/dist/auth/crypto.js');
const { default: Fastify } = await import('fastify');
const { default: cookie } = await import('@fastify/cookie');

try {
  await test('picker shows only permitted branches and rejects unrelated directories', () => {
    const home = path.join(scratch, 'home');
    const root = path.join(home, 'owner', 'projects');
    const project = path.join(root, 'example');
    const other = path.join(home, 'unrelated');
    fs.mkdirSync(project, { recursive: true });
    fs.mkdirSync(other);
    const alias = path.join(root, 'alias');
    fs.symlinkSync(other, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const roots = [{ path: root, exists: true }, { path: home, exists: true }];
    const view = target => browseProjectHome(target, home, roots);
    assert.equal(view(home).selectable, false);
    assert.deepEqual(view(home).entries.map(e => e.name), ['owner']);
    assert.deepEqual(view(root).entries.map(e => e.name), ['example']);
    assert.equal(view(project).selectable, true);
    assert.throws(() => view(other), { statusCode: 403 });
    assert.throws(() => view(alias), { statusCode: 403 });
    assert.throws(() => view(scratch), { statusCode: 403 });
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
    await request('/api/github/connection', token, 'DELETE');
    assert.equal((await request('/api/github/repos', token)).statusCode, 409);
  });
} finally {
  closeDb();
  fs.rmSync(scratch, { recursive: true, force: true });
}
