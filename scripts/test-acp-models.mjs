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

await test('parses only advertised thought_level selects and preserves separate legacy model variants', () => {
  const model = { models: { currentModelId: 'legacy-deep', availableModels: [{ modelId: 'legacy-deep', name: 'Legacy (Deep)' }] } };
  const legacy = parseModels(model);
  assert.equal(legacy.reasoning, undefined);
  const configOptions = [
    { id: 'ignored', category: 'thought_level', type: 'boolean', currentValue: true },
    { id: 'reasoning', category: 'custom', type: 'select', options: [{ value: 'ignored', name: 'Ignored' }] },
    { id: 'effort', category: 'thought_level', type: 'select', currentValue: 'deep', options: [
      { group: 'group', name: 'Group', options: [{ value: 'deep', name: 'Deep', description: 'Agent label' }, { value: 123, name: 'Invalid' }] },
    ] },
  ];
  const configured = parseModels({ ...model, configOptions });
  assert.equal(configured.currentId, 'legacy-deep');
  assert.deepEqual(configured.reasoning, { configId: 'effort', currentId: 'deep', options: [{ id: 'deep', name: 'Deep', description: 'Agent label' }] });
  assert.deepEqual(parseModels({ configOptions }, legacy), configured);
  assert.deepEqual(parseModels({ configOptions: [] }, configured), legacy);
  const unknownCurrent = parseModels({ configOptions: [{ ...configOptions.at(-1), currentValue: 'not-offered' }] });
  assert.equal(unknownCurrent.reasoning.currentId, null);
  assert.equal(parseModels({ configOptions: configOptions.slice(0, 2) }).reasoning, undefined);
});

await test('ACP model and reasoning changes reach the agent and are scoped to the conversation owner', async () => {
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-acp-model-')));
  const project = path.join(scratch, 'project');
  fs.mkdirSync(project);
  // The fixture is a Node script named `acp`; the app launches it exactly like the CLI.
  fs.writeFileSync(path.join(project, 'acp'), `
const readline = require('node:readline');
let currentValue = 'default';
let effort = 'brief';
const options = (showReasoning = true) => [
  { id: 'cli-model', type: 'select', category: 'model', currentValue, options: [{ value: 'default', name: 'Default' }, { value: 'review', name: 'Review' }] },
  ...(showReasoning ? [{ id: currentValue + '-effort', type: 'select', category: 'thought_level', currentValue: effort, options: currentValue === 'default'
    ? [{ value: 'brief', name: 'Brief' }, { value: 'balanced', name: 'Balanced' }]
    : [{ value: 'deep', name: 'Deep' }, { value: 'extra-depth', name: 'Extra depth' }] }] : []),
];
const frame = value => JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n';
const emit = value => process.stdout.write(frame(value));
const update = (configOptions, sessionId = 'mock-agent') => ({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'config_option_update', configOptions } } });
let pendingPromptId = null;
readline.createInterface({ input: process.stdin }).on('line', line => {
  const parsed = JSON.parse(line);
  const { id, method, params } = parsed;
  const done = result => emit({ id, result });
  if (method === 'initialize') done({ protocolVersion: 1 });
  else if (method === 'session/new') done({ sessionId: 'mock-agent', configOptions: options() });
  else if (method === 'session/set_config_option') {
    if (params.sessionId !== 'mock-agent') throw new Error('Unexpected ACP session');
    if (params.configId === 'cli-model' && params.value === 'review') {
      currentValue = params.value;
      effort = 'deep';
      done({ configOptions: options() });
    } else if (params.configId === 'review-effort' && params.value === 'extra-depth') {
      const oldOptions = options();
      effort = params.value;
      process.stdout.write(frame({ id, result: { configOptions: oldOptions } }) + frame(update(options())) + frame(update([], 'other-session')));
    } else throw new Error('Unexpected config RPC');
  } else if (method === 'session/prompt') {
    const hasImg = Array.isArray(params.prompt) && params.prompt.some(b => b.type === 'image' && b.mimeType === 'image/png' && b.data === 'AAAA');
    if (hasImg) {
      pendingPromptId = id;
      emit({ id: 9001, method: 'session/request_permission', params: { options: [{ optionId: 'allow-always', kind: 'allow_always', name: 'Allow always' }] } });
    } else {
      emit({ method: 'session/update', params: { sessionId: 'mock-agent', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Using ' + currentValue + ' at ' + effort } } } });
      emit(update(options(false)));
      done({ stopReason: 'end_turn' });
    }
  } else if (!method && id === 9001 && parsed.result) {
    emit({ method: 'session/update', params: { sessionId: 'mock-agent', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Approved:' + parsed.result.outcome.optionId } } } });
    emit({ id: pendingPromptId, result: { stopReason: 'end_turn' } });
    pendingPromptId = null;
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
    const models = () => events.findLast(ev => ev.type === 'models')?.payload;
    await runtime.prepare();
    assert.equal(models().currentId, 'default');
    assert.deepEqual(models().reasoning, { currentId: 'brief', options: [{ id: 'brief', name: 'Brief', description: undefined }, { id: 'balanced', name: 'Balanced', description: undefined }] });
    await runtime.setModel('not-offered');
    assert.equal(events.at(-1).type, 'model_error');
    const changingModel = runtime.setModel('review');
    await runtime.setReasoning('balanced');
    assert.match(events.at(-1).payload.message, /Wait for the current agent action/);
    await changingModel;
    assert.equal(models().currentId, 'review');
    assert.equal(models().reasoning.currentId, 'deep');
    assert.deepEqual(models().reasoning.options.map(option => option.id), ['deep', 'extra-depth']);
    await runtime.setReasoning('balanced');
    assert.equal(events.at(-1).type, 'model_error');
    assert.match(events.at(-1).payload.message, /not available/);
    const changingReasoning = runtime.setReasoning('extra-depth');
    await runtime.sendPrompt('Should not be sent');
    assert.equal(events.at(-1).type, 'error');
    await changingReasoning;
    const prompt = runtime.sendPrompt('Review the project');
    await runtime.setReasoning('deep');
    assert.match(events.at(-1).payload.message, /Wait for the current agent action/);
    await prompt;
    const reasoningSnapshots = events.flatMap(ev => ev.type === 'models' && ev.payload.reasoning ? [ev.payload.reasoning.currentId] : []);
    assert.equal(reasoningSnapshots.at(-1), 'extra-depth');
    assert.ok(events.some(ev => ev.type === 'message_chunk' && ev.payload.text === 'Using review at extra-depth'));
    assert.equal(events.at(-1).type, 'turn_complete');
    assert.equal(models().currentId, 'review');
    assert.equal('reasoning' in models(), false);
    await runtime.setReasoning('extra-depth');
    assert.equal(events.at(-1).type, 'model_error');
    assert.match(events.at(-1).payload.message, /does not expose/);

    // Request Review emits permission_request; Turbo auto-approves.
    const reviewImg = runtime.sendPrompt('Inspect', [{ name: 'pic.png', mimeType: 'image/png', kind: 'image', data: 'AAAA', size: 4 }]);
    for (let i = 0; i < 30 && !events.some(ev => ev.type === 'permission_request'); i++) {
      await new Promise(r => setTimeout(r, 20));
    }
    const reqEv = events.find(ev => ev.type === 'permission_request');
    assert.ok(reqEv);
    runtime.sendPermissionResponse(reqEv.payload.rpcId, 'allow-always');
    await reviewImg;
    assert.ok(events.some(ev => ev.type === 'message_chunk' && ev.payload.text === 'Approved:allow-always'));

    runtime.setExecutionMode('turbo');
    const beforeTurboCount = events.filter(ev => ev.type === 'permission_request').length;
    await runtime.sendPrompt('Inspect in turbo', [{ name: 'pic2.png', mimeType: 'image/png', kind: 'image', data: 'AAAA', size: 4 }]);
    assert.equal(events.filter(ev => ev.type === 'permission_request').length, beforeTurboCount);
    assert.equal(events.at(-1).type, 'turn_complete');
  } finally {
    acpManager.stopAll();
    closeDb();
    await fs.promises.rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
