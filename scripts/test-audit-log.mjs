import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';

test('audit history: pagination, actor snapshot, privacy and access', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-test-'));
  Object.assign(process.env, { DB_PATH: path.join(dir, 'test.db'), DB_ENCRYPTION_KEY: 'a'.repeat(64), APP_MASTER_KEY: 'b'.repeat(64) });
  const { getDb, closeDb } = await import('../server/dist/db/index.js');
  const { registerAuthRoutes } = await import('../server/dist/auth/routes.js');
  const { logAudit, requireAuth } = await import('../server/dist/auth/session.js');
  const { hashToken } = await import('../server/dist/auth/crypto.js');
  const app = Fastify();
  try {
    await app.register(cookie);
    await registerAuthRoutes(app);
    app.post('/api/rest/requests/:id', { preHandler: requireAuth }, async () => ({ ok: true }));
    const db = getDb();
    for (const role of ['admin', 'viewer']) {
      db.prepare('INSERT INTO users(id,username,password_hash,role,created_at,updated_at) VALUES (?,?,?,?,0,0)').run(role, role, 'fixture', role);
      db.prepare('INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at) VALUES (?,?,?,?,0)').run(role, role, hashToken(role.repeat(6)), Date.now()+60000);
    }
    const cookies = { agy_session: 'admin'.repeat(6) };
    const url = '/api/auth/audit-logs';
    const read = query => app.inject({ url: url + query, cookies });
    assert.equal((await app.inject({ url })).statusCode, 401);
    assert.equal((await app.inject({ url, cookies: { agy_session: 'viewer'.repeat(6) } })).statusCode, 403);
    for (let i=0; i<125; i++) logAudit('viewer', 'fixture', `item-${i}`, null);
    db.prepare('DELETE FROM users WHERE id = ?').run('viewer');
    const page = (await read('?action=fixture&page=3&pageSize=50')).json();
    assert.equal(page.total,125);
    assert.equal(page.logs.length,25);
    assert.equal(page.logs.at(-1).target,'item-0');
    assert.equal(page.logs[0].username,'viewer');
    assert.equal((await read('?q=ITEM-0')).json().total,1);
    assert.equal((await read('?from=2&to=1')).statusCode,400);
    assert.equal((await read('?pageSize=101')).statusCode,400);
    await app.inject({method:'POST',url:'/api/rest/requests/private-value?key=private-value', cookies, payload:{password:'private-value'}});
    const latest = (await read('')).json().logs[0];
    assert.equal(latest.status_code,200);
    assert.equal(latest.route,'/api/rest/requests/:id');
    assert.equal(latest.method,'POST');
    assert.ok(!JSON.stringify(latest).includes('private-value'));
    await app.inject({method:'POST',url:'/api/auth/login',payload:{username:'unknown',password:'private-value'}});
    const failed = (await read('?action=auth.login_failed')).json();
    assert.equal(failed.total,1);
    assert.equal(failed.logs[0].status_code,401);
  } finally {
    await app.close();
    closeDb();
    fs.rmSync(dir,{ recursive:true, force:true });
  }
});
