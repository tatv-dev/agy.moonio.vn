import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import type { AuthUser } from '../src/auth/session.js';

test('Codex workers use only bound profiles, isolated restricted turns and job-local cancellation', async t => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-worker-')));
  const root = path.join(tmp, 'project');
  fs.mkdirSync(root);
  Object.assign(process.env, {
    ALLOWED_ROOTS: root, CODEX_BIN: path.join(tmp, 'fixture-only'), CODEX_OWNER: 'owner', CODEX_RUN_AS: '',
    DB_PATH: path.join(tmp, 'test.db'), DB_ENCRYPTION_KEY: 'a'.repeat(64), APP_MASTER_KEY: 'b'.repeat(64),
  });
  const user: AuthUser = {
    id: 'u', username: 'viewer', role: 'viewer', sessionId: 'unused',
    permissions: { chat: true, chatRest: false, rest: false, db: false, ssh: false },
  };
  let email: string | null = 'fixture@example.invalid';
  let mcp = false;
  let sandbox = 'readOnly';
  let onTurn: (() => void) | undefined;
  const calls: { method: string; params: any; process: number }[] = [];
  const live = new Set<number>();
  let seq = 0;
  // In-memory stdio: exercise the provider and RPC framing without launching a CLI.
  const spawn = t.mock.method(cp, 'spawn', () => {
    const id = ++seq;
    live.add(id);
    const proc = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null,
      kill() { this.exitCode = 0; live.delete(id); proc.emit('close'); },
    });
    const send = (packet: object) => proc.stdout.write(JSON.stringify(packet) + '\n');
    proc.stdin.on('data', raw => {
      const request = JSON.parse(String(raw));
      const { method, params } = request;
      calls.push({ method, params, process: id });
      const reply = (result: object) => send({ id: request.id, result });
      switch (method) {
        case 'initialize': return reply({});
        case 'initialized': return;
        case 'account/read': return reply({ account: email && { type: 'chatgpt', email } });
        case 'model/list': return reply({ data: [{
          model: 'review', displayName: 'Review',
          supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
          defaultReasoningEffort: 'low',
        }, { model: 'hidden', hidden: true }] });
        case 'thread/start': return reply({ thread: { id: 'fresh', ephemeral: true }, sandbox: { type: sandbox }, cwd: root, approvalPolicy: 'never' });
        case 'mcpServerStatus/list': return reply({ data: mcp ? [{ name: 'unrestricted' }] : [] });
        case 'turn/start': {
          const turn = { id: 'current', status: 'completed' };
          reply({ turn });
          if (onTurn) return onTurn();
          const message = { threadId: 'fresh', turnId: 'current', itemId: 'out', delta: 'Result' };
          for (const change of [{ threadId: 'foreign' }, { turnId: 'other' }, {}]) {
            send({ method: 'item/agentMessage/delta', params: { ...message, ...change } });
          }
          send({ method: 'item/completed', params: { ...message, item: { type: 'agentMessage', id: 'out', text: 'Result' } } });
          return send({ method: 'turn/completed', params: { threadId: 'fresh', turn } });
        }
        default: throw new Error(`Unexpected method ${method}`);
      }
    });
    return proc;
  });
  syncBuiltinESMExports();
  const { getDb, closeDb } = await import('../src/db/index.js');
  const { codexFor, stopCodex, revokeCodexSessions } = await import('../src/codex/provider.js');
  const { listCodex, runCodex } = await import('../src/orchestration/codex.js');
  try {
    const db = getDb();
    db.prepare(`INSERT INTO users(id, username, password_hash, role, is_active, created_at, updated_at)
                VALUES ('u','viewer','unused','viewer',1,1,1)`).run();
    assert.deepEqual(await listCodex(user, root), []);
    assert.equal(seq, 0);
    const provider = codexFor('default');
    await provider.connectedKey();
    db.prepare("INSERT INTO codex_grants(profile_id, user_id) VALUES ('default','u')").run();
    email = null;
    assert.deepEqual(await listCodex(user, root), []);
    email = 'fixture@example.invalid';
    const models = await listCodex(user, root);
    assert.deepEqual(models, [{
      id: 'codex:default:review', modelId: 'review', profileId: 'default', name: 'Review (Original)', provider: 'codex',
      efforts: [{ id: 'low', name: 'Low', description: undefined }, { id: 'high', name: 'High', description: undefined }],
      defaultEffort: 'low',
    }]);
    const ctx = { user, root, model: models[0], task: 'Review changes', signal: new AbortController().signal, effort: 'high' };
    await assert.rejects(runCodex({ ...ctx, effort: 'bogus' }), /worker unavailable/);
    await assert.rejects(runCodex({ ...ctx, root: tmp }));
    await assert.rejects(runCodex({ ...ctx, model: { ...ctx.model, id: 'codex:default:hidden', modelId: 'hidden' } }));
    email = 'different@example.invalid';
    await assert.rejects(runCodex(ctx), /worker unavailable/);
    email = 'fixture@example.invalid';
    mcp = true;
    await assert.rejects(runCodex(ctx), /worker unavailable/);
    mcp = false;
    sandbox = 'workspaceWrite';
    await assert.rejects(runCodex(ctx), /worker unavailable/);
    sandbox = 'readOnly';
    assert.ok(!calls.some(c => c.method === 'turn/start'));
    assert.equal(await runCodex(ctx), 'Result');
    const start = calls.find(c => c.method === 'turn/start')!;
    assert.notEqual(start.process, 1);
    const thread = calls.find(c => c.process === start.process && c.method === 'thread/start')!.params;
    assert.equal(thread.cwd, root);
    assert.equal(thread.ephemeral, true);
    assert.equal(thread.approvalPolicy, 'never');
    assert.equal(thread.sandbox, 'read-only');
    assert.equal(start.params.approvalPolicy, 'never');
    assert.equal(start.params.effort, 'high');
    assert.equal(start.params.cwd, root);
    assert.equal(start.params.sandboxPolicy.type, 'readOnly');
    assert.equal(start.params.sandboxPolicy.networkAccess, false);
    assert.deepEqual(start.params.sandboxPolicy.access, { type: 'restricted', includePlatformDefaults: true, readableRoots: [root] });
    assert.deepEqual(start.params.input, [{ type: 'text', text: ctx.task, text_elements: [] }]);
    const controller = new AbortController();
    onTurn = () => controller.abort();
    await assert.rejects(runCodex({ ...ctx, signal: controller.signal }), { name: 'AbortError' });
    assert.deepEqual([...live], [1]);
    onTurn = () => {
      db.prepare('DELETE FROM codex_grants').run();
      revokeCodexSessions('default');
    };
    await assert.rejects(runCodex(ctx));
    await assert.rejects(runCodex(ctx), /Invalid Codex worker/);
    assert.deepEqual([...live], [1]);
    assert.equal(db.prepare('SELECT COUNT(*) FROM codex_sessions').pluck().get(), 0);
    assert.equal(db.prepare('SELECT COUNT(*) FROM agent_messages').pluck().get(), 0);
  } finally {
    stopCodex();
    spawn.mock.restore();
    syncBuiltinESMExports();
    closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
