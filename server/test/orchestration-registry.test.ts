import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AuthUser } from '../src/auth/session.js';

test('queued delegation checks the login, project, session, chat grant and provider again before sending', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-delegation-')));
  Object.assign(process.env, {
    DB_PATH: path.join(root, 'test.db'), DB_ENCRYPTION_KEY: 'a'.repeat(64), APP_MASTER_KEY: 'b'.repeat(64),
    ALLOWED_ROOTS: root, LOCAL_INFERENCE_SOCKET: '',
  });
  const { getDb, closeDb } = await import('../src/db/index.js');
  t.after(() => { closeDb(); fs.rmSync(root, { recursive: true, force: true }); });
  const { createDelegation } = await import('../src/orchestration/registry.js');
  const { createExternalProvider, updateExternalProvider } = await import('../src/external/store.js');
  const user: AuthUser = { id: 'viewer', username: 'test', role: 'viewer', sessionId: 'login',
    permissions: { chat: true, rest: false, chatRest: false, db: false, ssh: false } };
  const db = getDb();
  db.prepare('INSERT INTO projects(id,name,root_path,created_at) VALUES (?,?,?,?)').run('p', 'test', root, 1);
  db.exec(`INSERT INTO users(id,username,password_hash,role,created_at,updated_at) VALUES ('viewer','test','unused','viewer',1,1);
    INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at) VALUES ('login','viewer','unused',9999999999999,1);
    INSERT INTO agent_sessions(id,project_id,user_id,title,mode,created_at,updated_at) VALUES ('chat','p','viewer','test','acp',1,1);
    INSERT INTO user_project_access(user_id,project_id,created_at) VALUES ('viewer','p',1);`);
  const api = createExternalProvider({ name: 'Test', apiKey: 'test-private-key', preset: 'custom',
    baseUrl: 'https://example.invalid/v1', models: ['review'], apiFormat: 'openai-compatible' });
  const cfg = { mode: 'auto', allowExternal: true, allowedModels: [`external:${api.id}:review`] };
  const events: unknown[] = [];
  const create = (mode = 'acp') => createDelegation(user, 'chat', 'p', root, mode, cfg, items => events.push(items));
  const requests = t.mock.method(globalThis, 'fetch', async () => Response.json({ choices: [{ message: { content: 'reviewed' } }] }));
  assert.throws(() => create('codex'), /access expired/);
  assert.throws(() => create('headless'), /Unsupported/);
  const turn = create();
  assert.match(await turn.prepare('work'), /reviewed/);
  assert.doesNotMatch(JSON.stringify(events), /test-private-key/);
  for (const [deny, restore] of [
    ['UPDATE users SET allow_chat=0', 'UPDATE users SET allow_chat=1'],
    ['DELETE FROM user_project_access', "INSERT INTO user_project_access(user_id,project_id,created_at) VALUES ('viewer','p',1)"],
    ['UPDATE sessions SET expires_at=1', 'UPDATE sessions SET expires_at=9999999999999'],
  ]) {
    const queued = create();
    db.exec(deny);
    await assert.rejects(queued.prepare('private'), /access expired/);
    db.exec(restore);
  }
  const stale = create();
  updateExternalProvider(api.id, { enabled: false });
  await assert.rejects(stale.prepare('private'), /unavailable/);
  assert.equal(requests.mock.callCount(), 1);
});
