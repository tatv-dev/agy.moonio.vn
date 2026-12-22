import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import cookie from '@fastify/cookie';
import Fastify from 'fastify';

await test('scoped user can only access assigned project folders and admin can manage permissions', async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-user-access-')));
  const rootDir = path.join(tmp, 'projects');
  const projADir = path.join(rootDir, 'alpha');
  const projBDir = path.join(rootDir, 'beta');
  fs.mkdirSync(projADir, { recursive: true });
  fs.mkdirSync(projBDir, { recursive: true });
  fs.writeFileSync(path.join(projADir, 'hello.txt'), 'alpha-secret');
  fs.writeFileSync(path.join(projBDir, 'secret.txt'), 'beta-secret');

  Object.assign(process.env, {
    DB_PATH: path.join(tmp, 'test.db'),
    DB_ENCRYPTION_KEY: 'a'.repeat(64),
    APP_MASTER_KEY: 'b'.repeat(64),
    ALLOWED_ROOTS: rootDir,
    CODEX_OWNER: 'admin',
  });

  const { getDb, closeDb } = await import('../server/dist/db/index.js');
  const { hashPassword, hashToken } = await import('../server/dist/auth/crypto.js');
  const { registerAuthRoutes } = await import('../server/dist/auth/routes.js');
  const { registerProjectRoutes } = await import('../server/dist/projects/routes.js');
  const { registerAgentRoutes } = await import('../server/dist/antigravity/agent-routes.js');
  const { registerAgyAuthRoutes } = await import('../server/dist/antigravity/auth-helper.js');
  const { acpManager } = await import('../server/dist/antigravity/acp-bridge.js');
  const { getProjectAgyProfileId } = await import('../server/dist/antigravity/agy-profiles.js');
  const { registerCodexRoutes } = await import('../server/dist/codex/routes.js');

  const app = Fastify();
  try {
    const db = getDb();
    const now = Date.now();
    db.prepare(
      'INSERT INTO users (id, username, password_hash, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
    ).run('admin-1', 'admin', hashPassword('AdminPass123!'), 'admin', now, now);
    db.prepare(
      'INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run('sess-admin', 'admin-1', hashToken('admin-token-for-access-test'), now + 60_000, now);

    db.prepare('INSERT INTO projects (id, name, root_path, created_at, last_opened_at) VALUES (?, ?, ?, ?, ?)')
      .run('proj-a', 'Alpha', projADir, now, now);
    db.prepare('INSERT INTO projects (id, name, root_path, created_at, last_opened_at) VALUES (?, ?, ?, ?, ?)')
      .run('proj-b', 'Beta', projBDir, now, now);

    await app.register(cookie);
    await registerAuthRoutes(app);
    await registerProjectRoutes(app);
    await registerAgentRoutes(app);
    await registerAgyAuthRoutes(app);
    registerCodexRoutes(app);

    const asAdmin = (method, url, payload) => app.inject({
      method,
      url,
      headers: { cookie: 'agy_session=admin-token-for-access-test' },
      payload,
    });

    // 1. Admin creates a scoped user assigned only to proj-a
    const created = await asAdmin('POST', '/api/admin/users', {
      username: 'dev1',
      password: 'DevPassword123!',
      role: 'viewer',
      projectIds: ['proj-a'],
    });
    assert.equal(created.statusCode, 201, created.body);
    const devUser = created.json().user;
    assert.deepEqual(devUser.projectIds, ['proj-a']);

    // 2. Scoped user logs in
    const loginAsDev = () => app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'dev1', password: 'DevPassword123!' },
    });
    const login = await loginAsDev();
    assert.equal(login.statusCode, 200, login.body);
    const devCookie = login.headers['set-cookie'].split(';')[0];
    const asDev = (method, url, payload) => app.inject({
      method,
      url,
      headers: { cookie: devCookie },
      payload,
    });

    // 3. Scoped user only sees proj-a
    const listRes = await asDev('GET', '/api/projects');
    assert.equal(listRes.statusCode, 200);
    assert.deepEqual(listRes.json().projects.map((p) => p.id), ['proj-a']);

    // Allowed on proj-a
    assert.equal((await asDev('GET', '/api/projects/proj-a/tree')).statusCode, 200);
    assert.equal((await asDev('GET', '/api/projects/proj-a/file?path=hello.txt')).statusCode, 200);
    assert.equal((await asDev('GET', '/api/projects/proj-a/sessions')).statusCode, 200);

    // Denied on proj-b
    assert.equal((await asDev('GET', '/api/projects/proj-b/tree')).statusCode, 403);
    assert.equal((await asDev('GET', '/api/projects/proj-b/file?path=secret.txt')).statusCode, 403);
    assert.equal((await asDev('POST', '/api/projects/proj-b/search', { query: 'beta', mode: 'text' })).statusCode, 403);
    assert.equal((await asDev('GET', '/api/projects/proj-b/sessions')).statusCode, 403);
    assert.equal((await asDev('POST', '/api/projects/proj-b/sessions', { mode: 'acp' })).statusCode, 403);

    // Denied on admin & Codex routes (even though CODEX_OWNER is set, scoped user can still log in for AGY)
    assert.equal((await asDev('GET', '/api/projects/browse')).statusCode, 403);
    assert.equal((await asDev('POST', '/api/projects', { name: 'Hack', rootPath: projBDir })).statusCode, 403);
    assert.equal((await asDev('DELETE', '/api/projects/proj-a')).statusCode, 403);
    assert.equal((await asDev('GET', '/api/admin/users')).statusCode, 403);
    assert.equal((await asDev('GET', '/api/codex/account')).statusCode, 403);
    assert.equal((await asDev('POST', '/api/projects/proj-a/sessions', { mode: 'codex' })).statusCode, 403);
    assert.deepEqual((await asDev('GET', '/api/roots')).json().roots, []);

    // Project routing is admin-only and takes priority over either fallback mode.
    const routingUrl = '/api/agy/routing/projects/proj-a';
    const madeProfile = await asAdmin('POST', '/api/agy/profiles', { name: 'Project account' });
    assert.equal(madeProfile.statusCode, 201, madeProfile.body);
    const profileId = madeProfile.json().profile.id;
    assert.equal((await asAdmin('GET', '/api/agy/routing')).json().fallback, 'user');
    assert.equal((await asDev('PUT', routingUrl, { profileId })).statusCode, 403);
    assert.equal((await asDev('GET', '/api/agy/models?projectId=proj-b')).statusCode, 403);
    assert.equal((await asAdmin('PUT', routingUrl, { profileId: 'no-such-profile' })).statusCode, 404);
    assert.equal((await asAdmin('PUT', '/api/agy/routing/projects/missing', { profileId })).statusCode, 404);
    assert.equal((await asAdmin('PUT', `/api/admin/users/${devUser.id}`, { agyProfileId: profileId })).statusCode, 200);
    assert.equal(getProjectAgyProfileId(devUser.id, 'proj-a'), profileId);
    assert.equal((await asAdmin('PUT', '/api/agy/routing/fallback', { fallback: 'workspace' })).statusCode, 200);
    assert.equal(getProjectAgyProfileId(devUser.id, 'proj-a'), 'default');
    const assignment = await asAdmin('PUT', routingUrl, { profileId });
    assert.equal(assignment.statusCode, 200, assignment.body);
    assert.deepEqual(assignment.json().assignments, [{ projectId: 'proj-a', profileId }]);
    assert.equal(getProjectAgyProfileId(devUser.id, 'proj-a'), profileId);
    const createAgySession = async () => {
      const response = await asDev('POST', '/api/projects/proj-a/sessions', { mode: 'acp' });
      assert.equal(response.statusCode, 200, response.body);
      return response.json().session.id;
    };
    const assignedSession = await createAgySession();
    assert.equal(acpManager.getOrCreate(assignedSession, devUser.id)?.profileId, profileId);
    assert.equal((await asAdmin('PUT', routingUrl, { profileId: null })).json().assignments.length, 0);
    assert.equal(acpManager.getOrCreate(assignedSession, devUser.id)?.profileId, profileId);
    assert.equal(acpManager.getOrCreate(await createAgySession(), devUser.id)?.profileId, 'default');
    assert.equal((await asAdmin('PUT', routingUrl, { profileId })).statusCode, 200);
    const deletedProfile = await asAdmin('DELETE', `/api/agy/profiles/${profileId}`);
    assert.equal(deletedProfile.statusCode, 200, deletedProfile.body);
    assert.deepEqual(deletedProfile.json().routing.assignments, []);
    assert.equal(getProjectAgyProfileId(devUser.id, 'proj-a'), 'default');

    // Bulk routing applies only to the selected projects and rejects invalid batches in full.
    const bulkUrl = '/api/agy/routing/projects';
    const bulkProfile = await asAdmin('POST', '/api/agy/profiles', { name: 'Bulk routing account' });
    assert.equal(bulkProfile.statusCode, 201, bulkProfile.body);
    const bulkProfileId = bulkProfile.json().profile.id;
    const payload = { projectIds: ['proj-a', 'proj-b'], profileId: bulkProfileId };
    assert.equal((await asDev('PUT', bulkUrl, payload)).statusCode, 403);
    assert.equal((await asAdmin('PUT', bulkUrl, { ...payload, projectIds: ['proj-a', 'missing'] })).statusCode, 404);
    assert.deepEqual((await asAdmin('GET', '/api/agy/routing')).json().assignments, []);
    const bulkAssign = await asAdmin('PUT', bulkUrl, payload);
    assert.equal(bulkAssign.statusCode, 200, bulkAssign.body);
    assert.equal(getProjectAgyProfileId(devUser.id, 'proj-a'), bulkProfileId);
    assert.equal(getProjectAgyProfileId(devUser.id, 'proj-b'), bulkProfileId);
    const bulkClear = await asAdmin('PUT', bulkUrl, { projectIds: ['proj-a'], profileId: null });
    assert.equal(bulkClear.statusCode, 200, bulkClear.body);
    assert.deepEqual(bulkClear.json().assignments, [{ projectId: 'proj-b', profileId: bulkProfileId }]);
    assert.equal((await asAdmin('DELETE', '/api/agy/profiles/default')).statusCode, 400);

    // 4. Admin updates permissions using allowedPaths (including a folder not yet registered in projects)
    const projCDir = path.join(rootDir, 'gamma');
    fs.mkdirSync(projCDir, { recursive: true });
    fs.writeFileSync(path.join(projCDir, 'readme.md'), '# Gamma');

    // Reject path outside ALLOWED_ROOTS
    const badPath = await asAdmin('PUT', `/api/admin/users/${devUser.id}`, {
      projectIds: [],
      allowedPaths: [path.dirname(rootDir)],
    });
    assert.equal(badPath.statusCode, 403);

    const updated = await asAdmin('PUT', `/api/admin/users/${devUser.id}`, {
      projectIds: [],
      allowedPaths: [projBDir, projCDir],
    });
    assert.equal(updated.statusCode, 200, updated.body);
    assert.deepEqual(updated.json().user.allowedPaths, [projBDir, projCDir]);

    // proj-a is now denied; proj-b and auto-registered gamma are allowed
    assert.equal((await asDev('GET', '/api/projects/proj-a/tree')).statusCode, 403);
    assert.equal((await asDev('GET', '/api/projects/proj-b/tree')).statusCode, 200);
    const devProjects = (await asDev('GET', '/api/projects')).json().projects;
    assert.equal(devProjects.length, 2);
    const gamma = devProjects.find((p) => p.root_path === projCDir);
    assert.ok(gamma, 'gamma folder should be auto-registered and visible to the scoped user');
    assert.equal((await asDev('GET', `/api/projects/${gamma.id}/tree`)).statusCode, 200);

    // 5. Admin deactivates user -> session immediately revoked
    const disabled = await asAdmin('PUT', `/api/admin/users/${devUser.id}`, { isActive: false });
    assert.equal(disabled.statusCode, 200, disabled.body);
    assert.equal(disabled.json().user.isActive, false);
    assert.deepEqual(disabled.json().user.allowedPaths, [projBDir, projCDir]);
    assert.equal((await asDev('GET', '/api/projects')).statusCode, 401);
    assert.equal((await loginAsDev()).statusCode, 401);

    // 6. Reactivation allows a fresh sign-in, but does not restore the revoked session
    const enabled = await asAdmin('PUT', `/api/admin/users/${devUser.id}`, { isActive: true });
    assert.equal(enabled.statusCode, 200, enabled.body);
    assert.equal(enabled.json().user.isActive, true);
    assert.equal(enabled.json().user.role, 'viewer');
    assert.deepEqual(enabled.json().user.allowedPaths, [projBDir, projCDir]);
    assert.equal((await asDev('GET', '/api/projects')).statusCode, 401);
    assert.equal((await loginAsDev()).statusCode, 200);

    // 7. Admin cannot deactivate their own account
    const selfDisable = await asAdmin('PUT', '/api/admin/users/admin-1', { isActive: false });
    assert.equal(selfDisable.statusCode, 400, selfDisable.body);
    const secondAdmin = await asAdmin('POST', '/api/admin/users', { username: 'admin2', password: 'Admin2Password!', role: 'admin' });
    assert.equal(secondAdmin.statusCode, 201, secondAdmin.body);
    const deleteAdmin = await asAdmin('DELETE', `/api/admin/users/${secondAdmin.json().user.id}`);
    assert.equal(deleteAdmin.statusCode, 400, deleteAdmin.body);
    assert.equal((await asAdmin('GET', '/api/admin/users')).statusCode, 200);
  } finally {
    acpManager.stopAll();
    await app.close();
    closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
