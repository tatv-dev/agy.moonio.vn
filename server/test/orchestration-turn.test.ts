import test from 'node:test';
import assert from 'node:assert/strict';
import { DelegationTurn, orchestrationSchema } from '../src/orchestration/turn.js';
import type { WorkerModel } from '../src/orchestration/types.js';

const models: WorkerModel[] = (['acp', 'codex', 'local', 'external'] as const).map(provider => ({
  id: provider, name: provider.toUpperCase(), provider, modelId: `private-${provider}`, profileId: 'internal',
}));
const auto = { mode: 'auto', allowedModels: ['codex', 'local'], maxParallel: 2 };
function create(config: unknown, run: ConstructorParameters<typeof DelegationTurn>[1]['run']) {
  const events: string[][] = [];
  let allowed = true;
  const turn = new DelegationTurn(orchestrationSchema.parse(config), {
    catalog: async () => models, checkAccess() { if (!allowed) throw new Error('Access revoked'); }, run,
    publish(items) { events.push(items.map(item => item.status)); },
  });
  return { turn, events, revoke() { allowed = false; } };
}

test('pipeline uses only named roles, chains reports, never exposes internal identifiers', async () => {
  const calls: string[] = [];
  const { turn } = create({ mode: 'pipeline', planner: 'acp', executor: 'local', reviewer: 'codex', allowedModels: [] }, async (model, task) => {
    if (calls.length) assert.match(task, /report-acp/);
    if (model.id === 'codex') assert.match(task, /report-local/);
    calls.push(model.id);
    return `report-${model.id}`;
  });
  const output = await turn.prepare('Implement test', true);
  assert.deepEqual(calls, ['acp', 'local', 'codex']);
  assert.match(output, /report-codex/);
  assert.doesNotMatch(output, /private-|internal/);
  await assert.rejects(turn.call('list_available_models', {}));
});

test('rejects malformed config, stale IDs, and external workers without consent', async () => {
  for (const invalid of [{ ...auto, maxParallel: 4 }, { ...auto, allowedModels: [] }, { ...auto, mode: 'pipeline' }, { ...auto, apiKey: 'no' }]) {
    assert.equal(orchestrationSchema.safeParse(invalid).success, false);
  }
  for (const id of ['missing', 'external']) {
    const { turn } = create({ ...auto, allowedModels: [id] }, async () => { throw new Error('unexpected'); });
    await assert.rejects(turn.prepare('work', true), /not allowed/);
    assert.equal(turn.items.length, 0);
  }
});

test('Auto exposes exact approved models only, limits simultaneous work and stops on revocation', async () => {
  const { turn, events, revoke } = create(auto, (_, task, signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('secret')));
  }));
  await turn.prepare('work', true);
  const list = await turn.call('list_available_models', {}) as { models: WorkerModel[] };
  assert.deepEqual(list.models.map(m => m.id), ['codex', 'local']);
  assert.doesNotMatch(JSON.stringify(list), /private-|internal/);
  const spawn = (model: string) => turn.call('spawn_subagent', { model, task: 'review' }) as Promise<{ id: string }>;
  await assert.rejects(spawn('external'));
  const first = await spawn('codex');
  const second = await spawn('local');
  await assert.rejects(spawn('local'), /Wait/);
  await turn.call('cancel_subagent', first);
  assert.deepEqual(events.at(-1), ['cancelled', 'running']);
  await assert.rejects(turn.call('get_subagent_result', { id: 'unknown' }));
  revoke();
  await assert.rejects(turn.call('get_subagent_status', second), /revoked/);
  turn.stop();
  assert.deepEqual(events.at(-1), ['cancelled', 'cancelled']);
  await assert.rejects(spawn('local'));
});

test('Auto routing never expands allowed pool and bounds returned errors', async () => {
  const { turn } = create({ ...auto, planner: 'acp' }, async model => {
    if (model.id === 'acp') return JSON.stringify({ tasks: ['external','local','codex'].map(model => ({ model, task: 'review' })) });
    if (model.id === 'local') throw new Error('private provider credential');
    return model.name;
  });
  const report = await turn.prepare('task');
  assert.deepEqual(turn.items.map(i => i.name), ['ACP','LOCAL','CODEX']);
  assert.deepEqual(turn.items.map(i => i.status), ['completed','failed','completed']);
  assert.doesNotMatch(report + JSON.stringify(turn.items), /private provider credential/);
});

test('MCP follow-ups stay on the same model, turns cannot access each other and budget is enforced', async () => {
  const cfg = { ...auto, allowExternal: true, allowedModels: ['external'] };
  const { turn } = create(cfg, async () => 'proposal');
  const other = create(cfg, async () => 'other').turn;
  await turn.prepare('work', true);
  await other.prepare('work', true);
  const spawn = () => turn.call('spawn_subagent', { model: 'external', task: 'review' }) as Promise<{ id: string }>;
  const first = await spawn();
  await turn.call('get_subagent_result', first);
  await assert.rejects(other.call('get_subagent_result', first));
  const follow = await turn.call('send_subagent_message', { ...first, message: 'clarify' });
  await turn.call('get_subagent_result', follow);
  assert.match(turn.items[1].task, /proposal/);
  assert.equal(turn.items[1].name, 'EXTERNAL');
  for (let i = 2; i < 6; i++) await turn.call('get_subagent_result', await spawn());
  await assert.rejects(spawn(), /budget/);
  turn.stop(); other.stop();
});

test('cancellation releases discovery and pending results even if an adapter ignores the signal', { timeout: 2000 }, async () => {
  const stuck = () => new Promise<never>(() => {});
  const discovery = new DelegationTurn(orchestrationSchema.parse(auto), {
    catalog: stuck, run: stuck, checkAccess() {}, publish() {},
  });
  const waiting = discovery.prepare('work');
  discovery.stop();
  await assert.rejects(waiting, /cancelled/);
  const { turn } = create(auto, stuck);
  await turn.prepare('work', true);
  const first = await turn.call('spawn_subagent', { model: 'local', task: 'review' });
  await turn.call('cancel_subagent', first);
  assert.equal(turn.items[0].status, 'cancelled');
});

test('multi-role worker rules are validated, exposed to MCP/routing, and applied to worker prompts', async () => {
  assert.equal(orchestrationSchema.safeParse({ ...auto, modelRoles: { codex: ['unknown'] } }).success, false);
  const cfg = {
    mode: 'auto',
    allowedModels: ['codex', 'local'],
    maxParallel: 2,
    modelRoles: { codex: ['logic', 'review'], local: ['ui', 'docs'] },
  };
  const { turn: mcpTurn } = create(cfg, async () => 'done');
  const intro = await mcpTurn.prepare('Build UI and fix logic', true);
  assert.match(intro, /assigned roles/i);
  const list = await mcpTurn.call('list_available_models', {}) as {
    models: Array<{ id: string; description: string; roles: Array<{ id: string; label: string }> }>;
  };
  const codexModel = list.models.find(m => m.id === 'codex')!;
  assert.deepEqual(codexModel.roles.map(r => r.id), ['logic', 'review']);
  assert.match(codexModel.description, /Assigned roles: Complex Logic, Code Review/);

  const prompts: string[] = [];
  const { turn: routedTurn } = create({ ...cfg, planner: 'acp' }, async (model, task) => {
    prompts.push(`${model.id}::${task}`);
    if (model.id === 'acp') {
      assert.match(task, /Complex Logic/);
      assert.match(task, /UI \/ Frontend/);
      return JSON.stringify({ tasks: [{ model: 'local', task: 'Design layout' }] });
    }
    return 'layout proposal';
  });
  await routedTurn.prepare('Design layout');
  assert.equal(routedTurn.items[1].role, 'UI / Frontend · Docs / Research');
  assert.match(prompts[1], /Assigned specialty: UI \/ Frontend/);
});

test('reasoning effort selection passes through pipeline and worker pool and rejects invalid levels', async () => {
  const richModels: WorkerModel[] = [
    { id: 'codex', name: 'GPT', provider: 'codex', modelId: 'gpt', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' },
    { id: 'acp', name: 'Gemini', provider: 'acp', modelId: 'gem', efforts: [{ id: 'medium', name: 'Medium' }, { id: 'xhigh', name: 'Extra' }] },
  ];
  const calls: Array<{ id: string; effort?: string }> = [];
  const pipe = new DelegationTurn(orchestrationSchema.parse({
    mode: 'pipeline', planner: 'acp', plannerEffort: 'xhigh', executor: 'codex', executorEffort: 'high', allowedModels: [],
  }), {
    catalog: async () => richModels, checkAccess() {}, publish() {},
    run: async (model, _task, _signal, effort) => { calls.push({ id: model.id, effort }); return 'ok'; },
  });
  await pipe.prepare('task');
  assert.deepEqual(calls, [{ id: 'acp', effort: 'xhigh' }, { id: 'codex', effort: 'high' }]);
  assert.deepEqual(pipe.items.map(i => i.name), ['Gemini · Extra', 'GPT · High']);

  const bad = new DelegationTurn(orchestrationSchema.parse({
    mode: 'auto', allowedModels: ['codex'], modelEfforts: { codex: 'bogus' },
  }), {
    catalog: async () => richModels, checkAccess() {}, publish() {},
    run: async () => 'never',
  });
  await assert.rejects(bad.prepare('task', true), /reasoning level/i);
});
