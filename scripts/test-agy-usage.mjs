import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import cookie from '@fastify/cookie';
import Fastify from 'fastify';

await test('AGY quota is admin-only, non-cacheable, and ignores CLI diagnostics', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-quota-'));
  const cwd = process.cwd();
  const fixture = path.join(tmp, 'usage');
  const app = Fastify();
  Object.assign(process.env, { DB_PATH: path.join(tmp, 'test.db'), DB_ENCRYPTION_KEY: 'a'.repeat(64), APP_MASTER_KEY: 'b'.repeat(64), AGY_BIN: process.execPath });
  const { getDb, closeDb } = await import('../server/dist/db/index.js');
  try {
    process.chdir(tmp);
    fs.writeFileSync(fixture, `
if (process.argv.slice(2).join(' ') !== '--output-format text') process.exit(1);
console.log('\u001b[32mGemini Pro: 75% remaining\u001b[0m');
console.error('internal diagnostic');
`);
    const { registerSystemRoutes } = await import('../server/dist/system/routes.js');
    const { hashToken } = await import('../server/dist/auth/crypto.js');
    const db = getDb();
    for (const role of ['admin', 'viewer']) {
      const raw = `${role}-session-for-test`;
      db.prepare('INSERT INTO users (id, username, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)').run(role, role, 'unused', role);
      db.prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, 0)').run(role, role, hashToken(raw), Date.now() + 60_000);
    }
    await app.register(cookie);
    await registerSystemRoutes(app);
    const inject = role => app.inject({ url: '/api/system/agy-usage', headers: role ? { cookie: `agy_session=${role}-session-for-test` } : {} });
    assert.equal((await inject()).statusCode, 401);
    assert.equal((await inject('viewer')).statusCode, 403);
    const ok = await inject('admin');
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.headers['cache-control'], 'no-store');
    assert.equal(ok.json().text, 'Gemini Pro: 75% remaining');
    assert.ok(Number.isFinite(Date.parse(ok.json().checkedAt)));
    fs.writeFileSync(fixture, `console.error('private diagnostic'); process.exit(1);`);
    const unavailable = await inject('admin');
    assert.equal(unavailable.statusCode, 503);
    assert.doesNotMatch(unavailable.body, /private diagnostic/);
  } finally {
    await app.close();
    closeDb();
    process.chdir(cwd);
    await fs.promises.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
