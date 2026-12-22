import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import WebSocket from 'ws';

const models = [{ id: 'qwen', name: 'Qwen' }, { id: 'qwen-alt', name: 'Qwen Alt' }];

test('local chat keeps session history, bounds UTF-8 context and cancels without tool access', { timeout: 15000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-local-chat-'));
  const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\agy-local-test-${path.basename(dir)}` : path.join(dir, 'inference.sock');
  Object.assign(process.env, {
    DB_PATH: path.join(dir, 'test.db'), DB_ENCRYPTION_KEY: 'a'.repeat(64), APP_MASTER_KEY: 'b'.repeat(64), ALLOWED_ROOTS: dir,
  });
  delete process.env.LOCAL_INFERENCE_SOCKET;
  const { registerAgentRoutes } = await import('../src/antigravity/agent-routes.js');
  const { attachWebSocketServer } = await import('../src/antigravity/ws-handler.js');
  const { getDb, closeDb } = await import('../src/db/index.js');
  const { hashToken } = await import('../src/auth/crypto.js');
  const { SESSION_COOKIE_NAME } = await import('../src/auth/session.js');
  const app = Fastify();
  const calls: Array<{ modelId: string; prompt: string }> = [];
  let notifyGeneration: (() => void) | undefined;
  const inference = http.createServer(async (req, res) => {
    if (req.url === '/models') { res.end(JSON.stringify({ models })); return; }
    let body = '';
    for await (const chunk of req) body += chunk;
    const call = JSON.parse(body) as (typeof calls)[number];
    calls.push(call);
    notifyGeneration?.();
    if (call.prompt.endsWith('User: cancel me\n\nAssistant:')) return;
    res.end(JSON.stringify({ text: 'Local response' }));
  });
  const cleanupSockets = attachWebSocketServer(app);
  let ws: WebSocket | undefined;
  try {
    await app.register(cookie);
    await registerAgentRoutes(app);
    const base = await app.listen({ host: '127.0.0.1', port: 0 });
    const db = getDb();
    const now = Date.now();
    for (const [id, role] of [['owner', 'viewer'], ['other', 'admin']]) {
      db.prepare('INSERT INTO users (id, username, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, id, 'unused', role, now, now);
      db.prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, id, hashToken(`${id}-test-session-token`), now + 60000, now);
    }
    db.prepare('INSERT INTO projects (id, name, root_path, created_at) VALUES (?, ?, ?, ?)').run('project', 'Project', dir, now);
    db.prepare('INSERT INTO user_project_access VALUES (?, ?, ?)').run('owner', 'project', now);
    const headers = { cookie: `${SESSION_COOKIE_NAME}=owner-test-session-token` };
    const catalogUrl = '/api/local/models';
    assert.equal((await app.inject(catalogUrl)).statusCode, 401);
    const unconfigured = await app.inject({ url: catalogUrl, headers });
    assert.equal(unconfigured.headers['cache-control'], 'no-store');
    assert.deepEqual(unconfigured.json(), { models: [] });
    process.env.LOCAL_INFERENCE_SOCKET = socketPath;
    assert.equal((await app.inject({ url: catalogUrl, headers })).statusCode, 503);
    inference.listen(socketPath);
    await once(inference, 'listening');
    assert.deepEqual((await app.inject({ url: catalogUrl, headers })).json(), { models });

    const createUrl = '/api/projects/project/sessions';
    const invalid = await app.inject({ method: 'POST', url: createUrl, headers, payload: { mode: 'local' } });
    assert.equal(invalid.statusCode, 400);
    const created = await app.inject({ method: 'POST', url: createUrl, headers });
    assert.equal(created.statusCode, 200, created.body);
    const { session } = created.json();
    assert.equal(session.mode, 'acp');
    const insert = db.prepare('INSERT INTO agent_messages VALUES (?, ?, ?, ?, ?)');
    insert.run('history', session.id, 'assistant', JSON.stringify({ text: '😀'.repeat(2000), thought: 'private thought' }), now);
    insert.run('tool', session.id, 'tool', JSON.stringify({ text: 'private tool output' }), now + 1);
    const providerUrl = `/api/sessions/${session.id}/provider`;
    const switched = await app.inject({ method: 'POST', url: providerUrl, headers, payload: { mode: 'local', modelId: models[0].id } });
    assert.equal(switched.statusCode, 200, switched.body);
    assert.equal(switched.json().session.local_model_id, models[0].id);

    const wsUrl = `${base.replace('http', 'ws')}/ws/acp?sessionId=${session.id}`;
    const other = new WebSocket(wsUrl, { headers: { cookie: `${SESSION_COOKIE_NAME}=other-test-session-token` } });
    const otherClosed = once(other, 'close');
    const [denied] = await once(other, 'message');
    assert.equal(JSON.parse(denied.toString()).type, 'error');
    await otherClosed;

    ws = new WebSocket(wsUrl, { headers });
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    ws.on('message', raw => events.push(JSON.parse(raw.toString())));
    const next = async (type: string, match = (_payload: Record<string, unknown>) => true) => {
      while (true) {
        const i = events.findIndex(event => event.type === type && match(event.payload));
        if (i >= 0) return events.splice(i, 1)[0].payload;
        await once(ws!, 'message', { signal: AbortSignal.timeout(3000) });
      }
    };
    const send = (message: object) => ws!.send(JSON.stringify(message));
    assert.equal((await next('status')).mode, 'local');
    assert.equal((await next('models')).currentId, models[0].id);
    send({ type: 'set_model', modelId: models[1].id });
    await next('models', payload => payload.currentId === models[1].id);
    send({ type: 'prompt', text: 'not sent', attachments: [{}] });
    assert.match(String((await next('error')).message), /does not support attachments/);
    send({ type: 'prompt', text: '😀'.repeat(1100) });
    assert.match(String((await next('error')).message), /UTF-8 bytes/);
    assert.equal(calls.length, 0);
    const listed = await app.inject({ url: createUrl, headers });
    assert.equal(listed.json().sessions[0].local_model_id, models[1].id);

    send({ type: 'prompt', text: 'current user message' });
    assert.equal((await next('message_chunk')).text, 'Local response');
    await next('turn_complete');
    assert.equal(calls[0].modelId, models[1].id);
    assert.ok(Buffer.byteLength(calls[0].prompt, 'utf8') <= 4200);
    assert.match(calls[0].prompt, /Assistant: 😀/u);
    assert.match(calls[0].prompt, /User: current user message\n\nAssistant:$/);
    assert.doesNotMatch(calls[0].prompt, /private|\uFFFD/u);

    const started = new Promise<void>(resolve => { notifyGeneration = resolve; });
    send({ type: 'prompt', text: 'cancel me' });
    await started;
    const busy = await app.inject({ method: 'POST', url: providerUrl, headers, payload: { mode: 'acp' } });
    assert.equal(busy.statusCode, 409);
    send({ type: 'prompt', text: 'queued message' });
    await next('queue_update', payload => JSON.stringify(payload).includes('queued message'));
    send({ type: 'cancel' });
    assert.equal((await next('turn_complete')).cancelled, true);
    await next('turn_complete');
    assert.match(calls[2].prompt, /Assistant: Local response/);
    const response = await app.inject({ url: `/api/sessions/${session.id}/messages`, headers });
    const messages = response.json().messages;
    assert.equal(messages.filter((message: { content: { text?: string } }) => message.content.text === 'Local response').length, 2);
    const back = await app.inject({ method: 'POST', url: providerUrl, headers, payload: { mode: 'acp' } });
    assert.equal(back.statusCode, 409);
    assert.match(back.json().error, /keep local chat history private/);
    const retained = await app.inject({ url: `/api/sessions/${session.id}`, headers });
    assert.equal(retained.json().session.mode, 'local');
  } finally {
    ws?.terminate();
    cleanupSockets();
    await app.close();
    inference.closeAllConnections();
    await new Promise<void>(resolve => inference.close(() => resolve()));
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
