import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

test('ACP delegates via the session endpoint only during enabled turns and falls back if MCP is rejected', { timeout: 10000 }, async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-bridge-')));
  Object.assign(process.env, { DB_PATH: path.join(root, 'test.db'), ALLOWED_ROOTS: root,
    APP_MASTER_KEY: 'a'.repeat(64), DB_ENCRYPTION_KEY: 'b'.repeat(64), AGY_BIN: path.join(root, 'fake') });
  const { getDb, closeDb } = await import('../src/db/index.js');
  const { acpManager } = await import('../src/antigravity/acp-bridge.js');
  const { DelegationTurn, orchestrationSchema } = await import('../src/orchestration/turn.js');
  t.after(() => {
    acpManager.stopAll();
    t.mock.restoreAll();
    syncBuiltinESMExports();
    closeDb();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const db = getDb();
  db.prepare('INSERT INTO projects(id,name,root_path,created_at) VALUES (?,?,?,?)').run('p', 'test', root, 1);
  db.exec(`INSERT INTO users(id,username,password_hash,created_at,updated_at) VALUES ('u','test','unused',1,1);
    INSERT INTO agent_sessions(id,project_id,user_id,title,mode,created_at,updated_at) VALUES ('c','p','u','test','acp',1,1);`);
  let rejectMcp = false;
  let endpoint: { url: string; headers: { value: string }[] } | undefined;
  const prompts: string[] = [];
  const events: unknown[] = [];
  const opens: string[] = [];
  let tools: unknown;
  async function call(name: string, args: object) {
    const res = await fetch(endpoint!.url, { method: 'POST', headers: {
      'Content-Type': 'application/json', Authorization: endpoint!.headers[0].value,
    }, body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', id: 1, params: { name, arguments: args } }) });
    const { result } = await res.json() as { result: { isError?: boolean; content: { text: string }[] } };
    return result.isError ? 'denied' : JSON.parse(result.content[0].text);
  }
  t.mock.method(cp, 'spawn', () => {
    const proc = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      killed: false, exitCode: null, signalCode: null,
      kill() { this.killed = true; this.stdout.end(); this.stderr.end(); },
    });
    proc.stdin.on('data', async raw => {
      const { id, method, params } = JSON.parse(String(raw));
      const reply = (result: object) => proc.stdout.write(JSON.stringify({ id, result }) + '\n');
      if (method === 'initialize') return reply({ agentCapabilities: { mcpCapabilities: { http: true } } });
      if (method === 'session/new' || method === 'session/load') {
        endpoint = params.mcpServers[0];
        opens.push(`${method}:${Boolean(endpoint)}`);
        if (endpoint) proc.stderr.write(`${endpoint.headers[0].value}\n`);
        if (rejectMcp && endpoint) return proc.stdout.write(JSON.stringify({ id, error: { message: 'Internal error' } }) + '\n');
        return reply({ sessionId: 'acp' });
      }
      if (method === 'session/prompt') {
        prompts.push(JSON.stringify(params.prompt));
        if (endpoint) {
          tools = await call('list_available_models', {});
          if (tools !== 'denied') {
            const job = await call('spawn_subagent', { model: 'local:test', task: 'inspect' });
            await call('get_subagent_result', job);
          }
        }
        return reply({ stopReason: 'end_turn' });
      }
    });
    return proc;
  });
  syncBuiltinESMExports();
  const makeTurn = () => new DelegationTurn(orchestrationSchema.parse({ mode: 'auto', allowedModels: ['local:test'] }), {
    checkAccess() {}, publish() {}, run: async () => 'worker response',
    catalog: async () => [{ id: 'local:test', modelId: 'test', name: 'Test', provider: 'local' }],
  });
  const first = makeTurn();
  const runtime = acpManager.getOrCreate('c', 'u')!;
  runtime.on('event', event => events.push(event));
  await runtime.sendPrompt('Check', [], first);
  assert.match(prompts[0], /list_available_models/);
  assert.equal(first.items[0].result, 'worker response');
  assert.equal(JSON.stringify(events).includes(endpoint!.headers[0].value.split(' ')[1]), false);
  await runtime.sendPrompt('Ordinary chat');
  assert.equal(tools, 'denied');
  assert.doesNotMatch(prompts[1], /list_available_models|worker response/);
  acpManager.stopSession('c');
  rejectMcp = true;
  await acpManager.getOrCreate('c', 'u')!.sendPrompt('Another task', [], makeTurn());
  assert.deepEqual(opens, ['session/new:true', 'session/load:true', 'session/load:false']);
  assert.match(prompts[2], /worker response/);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT content_json FROM agent_messages').all()), /worker response|list_available_models/);
});
