import assert from 'node:assert/strict';
import test from 'node:test';
import { parseOpenCodeModelsOutput, parseOpenCodeRunOutput } from '../src/orchestration/opencode-worker.js';

test('parseOpenCodeModelsOutput parses model IDs, ignores noise, deduplicates, and sorts free models first', () => {
  const sample = [
    '# Available models',
    'opencode/claude-sonnet-4',
    'opencode/deepseek-v4.1-flash-free',
    'warning: something',
    'opencode/deepseek-v4.1-flash-free',
    'anthropic/claude-opus-4-5',
    '   ',
    'deepseek/deepseek-flash-free',
  ].join('\n');

  const models = parseOpenCodeModelsOutput(sample);
  assert.equal(models.length, 4);
  assert.equal(models[0].provider, 'opencode');
  assert.ok(models[0].name.endsWith('(free)'));
  assert.ok(models[1].name.endsWith('(free)'));
  assert.equal(models[0].id, 'opencode:deepseek/deepseek-flash-free');
  assert.equal(models[1].id, 'opencode:opencode/deepseek-v4.1-flash-free');
});

test('parseOpenCodeRunOutput extracts text from JSONL events and falls back to plain text', () => {
  const jsonl = [
    JSON.stringify({ type: 'tool_use', part: { tool: 'read_file', state: { input: { path: 'a.ts' } } } }),
    JSON.stringify({ type: 'text', part: { text: 'First paragraph.' } }),
    JSON.stringify({ type: 'text', text: 'Second paragraph.' }),
  ].join('\n');
  assert.equal(parseOpenCodeRunOutput(jsonl), 'First paragraph.\nSecond paragraph.');

  assert.equal(parseOpenCodeRunOutput('Plain CLI reply'), 'Plain CLI reply');
  assert.equal(parseOpenCodeRunOutput(JSON.stringify({ type: 'step_finish' })), '');
});
