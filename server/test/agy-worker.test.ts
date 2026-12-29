import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import type { AuthUser } from '../src/auth/session.js';

test('isolated AGY workers use fresh, tool-free sessions and only the routed profile and exact model', async t => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'test-agy-')));
  const root = path.join(tmp, 'project');
  fs.mkdirSync(root);
  Object.assign(process.env, {
    DB_PATH: path.join(tmp, 'test.db'), DB_ENCRYPTION_KEY: 'a'.repeat(64), APP_MASTER_KEY: 'b'.repeat(64),
    ALLOWED_ROOTS: root, AGY_BIN: path.join(tmp, 'no-real-cli'), AGY_RUN_AS: '',
  });
  const { closeDb, getDb } = await import('../src/db/index.js');
  t.after(() => { closeDb(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const { createAgyProfile, setProjectsAgyProfile, getAgyProfileEnv } = await import('../src/antigravity/agy-profiles.js');
  const { listAgy, runAgy } = await import('../src/orchestration/agy-worker.js');
  const db = getDb();
  db.prepare('INSERT INTO projects (id,name,root_path,created_at) VALUES (?,?,?,?)').run('p', 'test', root, 1);
  const user: AuthUser = { id: 'u', username: 'test', sessionId: 'unused', role: 'admin',
    permissions: { chat: true, rest: false, chatRest: false, db: false, ssh: false } };
  const profile = createAgyProfile('Routed');
  setProjectsAgyProfile(['p'], profile.id);
  const home = getAgyProfileEnv(profile.id).HOME!;
  let version = '1.2.1';
  let mode = 'normal';
  let failSandbox = false;
  const cancel = new AbortController();
  const workspaces = new Set<string>();
  const requests: any[] = [];
  let live = 0;
  t.mock.method(cp, 'execFile', (_bin: string, args: string[], opts: any, cb: Function) => {
    assert.deepEqual(args, ['--version']);
    assert.equal(opts.env.APP_MASTER_KEY, undefined);
    cb(null, `agy ${version} (linux-x64)`, '');
  });
  t.mock.method(cp, 'spawn', (_bin: string, args: string[], { cwd, env }: any) => {
    assert.ok(args[0] === 'acp' && args[1] === '--agent' && (args.length === 3 || (args.length === 4 && args[3] === '--sandbox')));
    assert.equal(env.HOME, home);
    assert.equal(env.DB_ENCRYPTION_KEY, undefined);
    assert.ok(!cwd.startsWith(root) && !workspaces.has(cwd) || (failSandbox && args.length === 3));
    workspaces.add(cwd);
    const agent = fs.readFileSync(path.join(cwd, '.agents', 'agents', `${args[2]}.md`), 'utf8');
    assert.match(agent, /excludeDefaultComponents: true\ntools: \[\]\nmcpServers: \[\]/);
    live++;
    const proc = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), killed: false,
      kill() { if (!this.killed) live--; this.killed = true; this.stdout.end(); },
    });
    if (failSandbox && args.includes('--sandbox')) {
      setImmediate(() => proc.kill());
      return proc;
    }
    const send = (msg: object) => proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
    const config = (currentValue: string, thought = 'medium') => ({ configOptions: [
      { type: 'select', category: 'model', id: 'pick', currentValue, options: [{ value: 'other', name: 'Other' }, { value: 'exact', name: 'Exact' }] },
      { type: 'select', category: 'thought_level', id: 'think', currentValue: thought, options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
    ] });
    let activeModel = 'other';
    let activeThought = 'medium';
    proc.stdin.on('data', raw => {
      const msg = JSON.parse(String(raw));
      requests.push(msg);
      const reply = (result: object) => send({ id: msg.id, result });
      const update = (sessionUpdate: string, text: string, sessionId = 'new') => send({ method: 'session/update',
        params: { sessionId, update: { sessionUpdate, content: { type: 'text', text } } } });
      switch (msg.method) {
        case 'initialize':
          assert.deepEqual(msg.params.clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
          return reply({ protocolVersion: 1 });
        case 'session/new':
          assert.deepEqual(msg.params, { cwd, mcpServers: [] });
          activeModel = 'other';
          activeThought = 'medium';
          return reply({ sessionId: 'new', ...config(activeModel, activeThought) });
        case 'session/set_config_option':
          if (msg.params.configId === 'pick') {
            assert.deepEqual(msg.params, { sessionId: 'new', configId: 'pick', value: 'exact' });
            activeModel = mode === 'mismatch' ? 'other' : 'exact';
          } else {
            assert.deepEqual(msg.params, { sessionId: 'new', configId: 'think', value: 'high' });
            activeThought = 'high';
          }
          return reply(config(activeModel, activeThought));
        case 'session/prompt':
          assert.deepEqual(msg.params, { sessionId: 'new', prompt: [{ type: 'text', text: 'task only' }] });
          if (mode === 'cancel') return cancel.abort();
          if (mode === 'tool') return update('tool_call', 'blocked');
          send({ method: 'session/request_permission', id: msg.id, params: { options: [{ kind: 'allow_once' }] } });
          send({ method: 'terminal/create', id: 'terminal' });
          update('agent_thought_chunk', 'not output');
          update('agent_message_chunk', 'foreign', 'other');
          update('agent_message_chunk', 'first ');
          update('agent_message_chunk', 'second');
          return reply({ stopReason: 'end_turn' });
      }
    });
    return proc;
  });

  await assert.rejects(listAgy(user, root, 'wrong'));
  await assert.rejects(listAgy({ ...user, role: 'viewer' }, root));
  version = '1.2.0';
  await assert.rejects(listAgy(user, root));
  assert.equal(workspaces.size, 0);
  version = '1.2.1';
  const [, model] = await listAgy(user, root);
  assert.equal(model.id, `agy:${profile.id}:exact`);
  assert.equal(model.provider, 'acp');
  assert.deepEqual(model.efforts?.map(e => e.id), ['medium', 'high']);
  const ctx = { user, root, model, task: 'task only', signal: cancel.signal, effort: 'high' };
  assert.equal(await runAgy(ctx), 'first second');
  assert.ok(requests.some(m => m.method === 'session/set_config_option' && m.params?.configId === 'think' && m.params?.value === 'high'));
  failSandbox = true;
  assert.equal(await runAgy(ctx), 'first second');
  failSandbox = false;
  assert.equal(requests.find(m => m.result)?.result.outcome.outcome, 'cancelled');
  assert.equal(requests.find(m => m.id === 'terminal').error.code, -32601);
  assert.equal(requests.some(m => m.method === 'session/load'), false);
  await assert.rejects(runAgy({ ...ctx, model: { ...model, id: `agy:${profile.id}:missing`, modelId: 'missing' } }));
  mode = 'mismatch';
  await assert.rejects(runAgy(ctx));
  assert.equal(requests.filter(m => m.method === 'session/prompt').length, 2);
  mode = 'tool';
  await assert.rejects(runAgy(ctx));
  mode = 'cancel';
  await assert.rejects(runAgy(ctx), { name: 'AbortError' });
  assert.ok(requests.some(m => m.method === 'session/cancel'));
  const count = workspaces.size;
  await assert.rejects(runAgy(ctx), { name: 'AbortError' });
  setProjectsAgyProfile(['p'], null);
  await assert.rejects(runAgy({ ...ctx, signal: new AbortController().signal }), /Invalid AGY worker/);
  assert.equal(workspaces.size, count);
  assert.equal(live, 0);
  for (const cwd of workspaces) assert.equal(fs.existsSync(cwd), false);
});
