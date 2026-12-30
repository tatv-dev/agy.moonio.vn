import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseOpenCodeModelsOutput, parseOpenCodeRunOutput, parseOpenCodeRunResult } from '../src/orchestration/opencode-worker.js';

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

test('parseOpenCodeRunOutput and parseOpenCodeRunResult extract text, sessionID, and token stats', () => {
  const jsonl = [
    JSON.stringify({ type: 'step_start', sessionID: 'ses_abc123', part: { type: 'step-start' } }),
    JSON.stringify({ type: 'tool_use', part: { tool: 'read_file', state: { input: { path: 'a.ts' } } } }),
    JSON.stringify({ type: 'text', sessionID: 'ses_abc123', part: { text: 'First paragraph.' } }),
    JSON.stringify({ type: 'text', text: 'Second paragraph.' }),
    JSON.stringify({
      type: 'step_finish',
      sessionID: 'ses_abc123',
      part: {
        reason: 'stop',
        cost: 0,
        tokens: { input: 3495, output: 12, reasoning: 24, cache: { read: 1536, write: 10 } },
      },
    }),
  ].join('\n');
  assert.equal(parseOpenCodeRunOutput(jsonl), 'First paragraph.\nSecond paragraph.');
  const res = parseOpenCodeRunResult(jsonl);
  assert.equal(res.sessionId, 'ses_abc123');
  assert.deepEqual(res.tokens, { input: 3495, output: 12, reasoning: 24, cacheRead: 1536, cacheWrite: 10 });

  assert.equal(parseOpenCodeRunOutput('Plain CLI reply'), 'Plain CLI reply');
  assert.equal(parseOpenCodeRunOutput(JSON.stringify({ type: 'step_finish' })), '');
});

test('opencode_sessions persists native sessionID mapping and accumulates token/cache stats', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-opencode-map-'));
  const prevDbPath = process.env.DB_PATH;
  process.env.DB_PATH = path.join(tmpDir, 'test.sqlite');
  try {
    const { closeDb, getDb } = await import('../src/db/index.js');
    const { getMappedOpenCodeSession, saveMappedOpenCodeSession } = await import('../src/orchestration/opencode-worker.js');
    const db = getDb();
    const now = Date.now();
    db.prepare(
      "INSERT OR REPLACE INTO users (id, username, password_hash, role, is_active, created_at, updated_at) VALUES ('u_oc1', 'opencode_test_user', 'x', 'admin', 1, ?, ?)",
    ).run(now, now);
    db.prepare(
      "INSERT OR REPLACE INTO projects (id, name, root_path, created_at) VALUES ('p_oc1', 'demo', ?, ?)",
    ).run(tmpDir, now);
    db.prepare(
      "INSERT OR REPLACE INTO agent_sessions (id, project_id, user_id, title, mode, status, created_at, updated_at) VALUES ('s_oc1', 'p_oc1', 'u_oc1', 'chat', 'opencode', 'idle', ?, ?)",
    ).run(now, now);

    assert.equal(getMappedOpenCodeSession('s_oc1', 'opencode/deepseek-v4.1-flash-free'), null);
    saveMappedOpenCodeSession('s_oc1', 'opencode/deepseek-v4.1-flash-free', 'ses_first', {
      input: 1000, output: 50, reasoning: 10, cacheRead: 400, cacheWrite: 0,
    });
    assert.equal(getMappedOpenCodeSession('s_oc1', 'opencode/deepseek-v4.1-flash-free'), 'ses_first');

    saveMappedOpenCodeSession('s_oc1', 'opencode/deepseek-v4.1-flash-free', 'ses_first', {
      input: 500, output: 20, reasoning: 0, cacheRead: 450, cacheWrite: 0,
    });
    const row = db
      .prepare('SELECT opencode_session_id, input_tokens, output_tokens, cache_read_tokens FROM opencode_sessions WHERE agent_session_id = ?')
      .get('s_oc1') as { opencode_session_id: string; input_tokens: number; output_tokens: number; cache_read_tokens: number };
    assert.equal(row.opencode_session_id, 'ses_first');
    assert.equal(row.input_tokens, 1500);
    assert.equal(row.output_tokens, 70);
    assert.equal(row.cache_read_tokens, 850);
    closeDb();
  } finally {
    if (prevDbPath === undefined) delete process.env.DB_PATH;
    else process.env.DB_PATH = prevDbPath;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // Windows SQLite WAL handle cleanup
    }
  }
});
