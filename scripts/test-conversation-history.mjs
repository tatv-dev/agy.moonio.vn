import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';

await test('history lists only conversations with activity for the current user and project, without deleting drafts', async (t) => {
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-history-test-')));
  Object.assign(process.env, { DB_PATH: path.join(scratch, 'test.db'), ALLOWED_ROOTS: scratch, DB_ENCRYPTION_KEY: 'a'.repeat(64), APP_MASTER_KEY: 'b'.repeat(64), CODEX_OWNER: '' });
  const { getDb, closeDb } = await import('../server/dist/db/index.js');
  const { registerAgentRoutes } = await import('../server/dist/antigravity/agent-routes.js');
  const { hashToken } = await import('../server/dist/auth/crypto.js');
  const app = Fastify();
  try {
    await app.register(cookie);
    await registerAgentRoutes(app);
    const db = getDb();
    for (const id of ['owner', 'other']) db.prepare('INSERT INTO users (id, username, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)').run(id, id, 'unused', 'admin');
    const token = 'conversation-history-owner-test-token';
    db.prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, 0)').run('auth-session', 'owner', hashToken(token), Date.now() + 60000);
    for (const id of ['main', 'other']) {
      const root = path.join(scratch, id); fs.mkdirSync(root);
      db.prepare('INSERT INTO projects (id, name, root_path, created_at) VALUES (?, ?, ?, 0)').run(id, id, root);
    }
    const inject = (url, method = 'GET', payload) => app.inject({ url, method, payload, headers: { cookie: `agy_session=${token}` } });
    const list = async () => {
      const res = await inject('/api/projects/main/sessions');
      assert.equal(res.statusCode, 200, res.body);
      return res.json().sessions.map(s => s.id);
    };
    const add = (id, mode, time, user = 'owner', project = 'main') => db.prepare(`INSERT INTO agent_sessions (id, project_id, user_id, title, mode, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'idle', 0, ?)`).run(id, project, user, id, mode, time);
    const message = (id, role = 'user') => db.prepare('INSERT INTO agent_messages (id, agent_session_id, role, content_json, created_at) VALUES (?, ?, ?, ?, 1)').run(`msg-${id}`, id, role, JSON.stringify({ text: 'Saved activity' }));
    add('empty-codex', 'codex', 10);
    add('codex', 'codex', 6); message('codex');
    add('agy', 'acp', 3); message('agy', 'tool');
    add('unowned', 'acp', 11, 'other'); message('unowned');
    add('another-project', 'acp', 12, 'owner', 'other'); message('another-project');
    const created = await inject('/api/projects/main/sessions', 'POST', { mode: 'acp', title: 'Draft' });
    assert.equal(created.statusCode, 200, created.body);
    const draft = created.json().session.id;
    assert.deepEqual(await list(), ['codex', 'agy']);
    assert.deepEqual((await inject(`/api/sessions/${draft}/messages`)).json(), { messages: [] });
    assert.ok(db.prepare('SELECT id FROM agent_sessions WHERE id = ?').get('empty-codex'));
    message(draft);
    assert.deepEqual(await list(), [draft, 'codex', 'agy']);

    await t.test('paginates messages in stable order without exposing other sessions', async () => {
      add('long', 'acp', 0);
      const base = '/api/sessions/long/messages';
      const insert = db.prepare('INSERT INTO agent_messages (id, agent_session_id, role, content_json, created_at) VALUES (?, ?, ?, ?, ?)');
      const ids = Array.from({ length: 83 }, (_, i) => `long-${83 - i}`);
      for (const [i, id] of ids.entries()) insert.run(id, 'long', i % 2 ? 'assistant' : 'user', '{}', i < 5 ? 1 : 2);
      const load = async (before) => {
        const res = await inject(`${base}?limit=40${before ? `&before=${encodeURIComponent(before)}` : ''}`);
        assert.equal(res.statusCode, 200, res.body);
        return res.json();
      };
      const latest = await load();
      assert.deepEqual(latest.messages.map(m => m.id), ids.slice(43));
      assert.equal(latest.olderCursor, ids[43]);
      insert.run('new', 'long', 'user', '{}', 3);
      const middle = await load(latest.olderCursor);
      assert.deepEqual(middle.messages.map(m => m.id), ids.slice(3, 43));
      const oldest = await load(middle.olderCursor);
      assert.deepEqual(oldest.messages.map(m => m.id), ids.slice(0, 3));
      assert.equal(oldest.olderCursor, null);
      assert.equal((await load()).messages.at(-1).id, 'new');
      assert.equal((await inject(`${base}?limit=40&before=msg-unowned`)).statusCode, 400);
      assert.equal((await inject('/api/sessions/unowned/messages?limit=40')).statusCode, 404);
      assert.equal((await inject(`${base}?limit=101`)).statusCode, 400);
      assert.equal((await inject(`${base}?before=${ids[43]}`)).statusCode, 400);
      assert.deepEqual((await inject(`${base}?limit=40&before=${ids[0]}`)).json(), { messages: [], olderCursor: null });
    });
  } finally {
    await app.close();
    closeDb();
    await fs.promises.rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
