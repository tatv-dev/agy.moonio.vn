import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const { parseModels } = await import('../server/dist/antigravity/acp-models.js');

await test('extracts stable grouped models, legacy models, and no-model capability', () => {
  assert.deepEqual(parseModels({ configOptions: [{ id: 'mode', category: 'mode', type: 'select', options: [{ value: 'plan', name: 'Plan' }] }] }), { options: [], currentId: null });
  const stable = parseModels({ configOptions: [{ id: 'selection', category: 'model', type: 'select', currentValue: 'm2', options: [{ group: 'g', options: [{ value: 'm1', name: 'One' }, { value: 'm2', name: 'Two', description: 'Second' }] }] }] });
  assert.deepEqual(stable.options.map(model => model.id), ['m1', 'm2']);
  assert.equal(stable.currentId, 'm2');
  assert.equal(stable.configId, 'selection');
  const legacy = parseModels({ models: { currentModelId: 'old', availableModels: [{ modelId: 'old', name: 'Legacy' }] } });
  assert.equal(legacy.currentId, 'old');
  assert.equal(legacy.configId, undefined);
  assert.deepEqual(parseModels({ configOptions: {} }), { options: [], currentId: null });
});

await test('ACP model changes reach the agent and are scoped to the conversation owner', async () => {
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-acp-model-')));
  const project = path.join(scratch, 'project');
  fs.mkdirSync(project);
  // The fixture is a Node script named `acp`; the app launches it exactly like the CLI.
  fs.writeFileSync(path.join(project, 'acp'), `
const readline = require('node:readline');
let currentValue = 'default';
const options = () => [{ id: 'cli-model', type: 'select', category: 'model', currentValue, options: [{ value: 'default', name: 'Default' }, { value: 'review', name: 'Review' }] }];
const emit = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  const done = result => emit({ id, result });
  if (method === 'initialize') done({ protocolVersion: 1 });
  else if (method === 'session/new') done({ sessionId: 'mock-agent', configOptions: options() });
  else if (method === 'session/set_config_option') {
    if (params.configId !== 'cli-model' || params.sessionId !== 'mock-agent' || params.value !== 'review') throw new Error('Unexpected model RPC');
    currentValue = params.value;
    done({ configOptions: options() });
  } else if (method === 'session/prompt') {
    emit({ method: 'session/update', params: { sessionId: 'mock-agent', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Using ' + currentValue } } } });
    done({ stopReason: 'end_turn' });
  }
});
`);
  Object.assign(process.env, { DB_PATH: path.join(scratch, 'test.db'), ALLOWED_ROOTS: scratch, DB_ENCRYPTION_KEY: 'c'.repeat(64), APP_MASTER_KEY: 'd'.repeat(64), AGY_BIN: process.execPath });
  const { getDb, closeDb } = await import('../server/dist/db/index.js');
  const { acpManager } = await import('../server/dist/antigravity/acp-bridge.js');
  let runtime;
  try {
    const db = getDb();
    for (const id of ['owner', 'another']) db.prepare('INSERT INTO users (id, username, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)').run(id, id, 'unused', 'admin');
    db.prepare('INSERT INTO projects (id, name, root_path, created_at) VALUES (?, ?, ?, 0)').run('p', 'fixture', project);
    db.prepare('INSERT INTO agent_sessions (id, project_id, user_id, title, mode, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0)').run('chat', 'p', 'owner', 'fixture', 'acp', 'idle');
    runtime = acpManager.getOrCreate('chat', 'owner');
    assert.ok(runtime);
    assert.equal(acpManager.getOrCreate('chat', 'another'), null);
    const events = [];
    runtime.on('event', ev => events.push(ev));
    await runtime.prepare();
    assert.equal(events.filter(ev => ev.type === 'models').at(-1)?.payload.currentId, 'default');
    await runtime.setModel('not-offered');
    assert.equal(events.at(-1).type, 'model_error');
    await runtime.setModel('review');
    assert.equal(events.at(-1).payload.currentId, 'review');
    await runtime.sendPrompt('Review the project');
    assert.ok(events.some(ev => ev.type === 'message_chunk' && ev.payload.text === 'Using review'));
    assert.equal(events.at(-1).type, 'turn_complete');
  } finally {
    acpManager.stopAll();
    closeDb();
    await fs.promises.rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
