import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { WorkerContext, WorkerModel } from '../src/orchestration/types.js';

function context(model: WorkerModel, signal = new AbortController().signal): WorkerContext {
  return {
    user: {
      id: 'user', username: 'private-user', role: 'viewer', sessionId: 'private-session',
      permissions: { chat: true, chatRest: false, rest: false, db: false, ssh: false },
    },
    root: '/private-project', task: 'Explain recursion.', model, signal,
  };
}

test('API workers use only the selected model and current task', { timeout: 15000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-api-workers-'));
  const socket = process.platform === 'win32' ? `\\\\.\\pipe\\${path.basename(dir)}` : path.join(dir, 'inference.sock');
  const env = { ...process.env };
  Object.assign(process.env, {
    DB_PATH: path.join(dir, 'test.db'), DB_ENCRYPTION_KEY: 'a'.repeat(64), APP_MASTER_KEY: 'b'.repeat(64),
    ALLOWED_ROOTS: dir, LOCAL_INFERENCE_SOCKET: socket,
  });
  const localCalls: unknown[] = [];
  const inference = http.createServer(async (req, res) => {
    if (req.url === '/models') return res.end(JSON.stringify({ models: [{ id: 'tiny', name: 'Tiny' }] }));
    if (req.url !== '/generate') return res.writeHead(404).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    localCalls.push(JSON.parse(body));
    res.end(JSON.stringify({ text: 'x'.repeat(9000) }));
  });
  const { closeDb } = await import('../src/db/index.js');
  t.after(() => {
    inference.close();
    closeDb();
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  inference.listen(socket);
  await once(inference, 'listening');
  const requests: { url: string; init: RequestInit }[] = [];
  let reply = () => Response.json({ choices: [{ message: { content: 'answer' } }] });
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    return reply();
  });
  const { createExternalProvider, updateExternalProvider } = await import('../src/external/store.js');
  const { listApiWorkers, runApiWorker } = await import('../src/orchestration/api-workers.js');
  const apiKey = 'test-secret-token';
  const base = { apiKey, preset: 'custom', baseUrl: 'https://example.invalid/v1', models: ['model:version'] };
  const open = createExternalProvider({ ...base, name: 'Open', apiFormat: 'openai-compatible' });
  const claude = createExternalProvider({ ...base, name: 'Messages', apiFormat: 'anthropic-messages' });
  createExternalProvider({ ...base, name: 'Disabled', apiFormat: 'openai-compatible', enabled: false });
  const workers = await listApiWorkers();
  const local = workers.find(w => w.id === 'local:tiny')!;
  const compatible = workers.find(w => w.id === `external:${open.id}:model:version`)!;
  const messages = workers.find(w => w.id === `external:${claude.id}:model:version`)!;
  assert.equal(workers.length, 3);
  assert.deepEqual(local, { id: 'local:tiny', modelId: 'tiny', name: 'Tiny', provider: 'local' });
  assert.equal(compatible.modelId, `${open.id}:model:version`);
  assert.equal(messages.modelId, `${claude.id}:model:version`);
  assert.doesNotMatch(JSON.stringify(workers), /test-secret-token|example.invalid|maskedKey/);
  assert.equal(requests.length, 0);

  await t.test('local client receives no workspace, history or tools and caps output', async () => {
    const ctx = context(local);
    assert.equal(await runApiWorker(ctx), 'x'.repeat(8192));
    await assert.rejects(runApiWorker(context(local, AbortSignal.abort())), { name: 'AbortError' });
    assert.deepEqual(localCalls, [{ modelId: 'tiny', prompt: ctx.task, maxTokens: 512 }]);
  });

  await t.test('both HTTP formats send one text message and extract only text', async () => {
    for (const model of [compatible, messages]) {
      const anthropic = model === messages;
      if (anthropic) reply = () => Response.json({ content: [
        { type: 'text', text: 'first' }, { type: 'tool_use', text: 'ignored' }, { type: 'text', text: 'second' },
      ] });
      const ctx = context(model);
      assert.equal(await runApiWorker(ctx), anthropic ? 'first\nsecond' : 'answer');
      const { url, init } = requests.at(-1)!;
      assert.equal(url, base.baseUrl + (anthropic ? '/messages' : '/chat/completions'));
      assert.equal(init.method, 'POST');
      assert.equal(init.signal, ctx.signal);
      assert.equal(init.redirect, 'error');
      assert.deepEqual(init.headers, anthropic
        ? { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': apiKey }
        : { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` });
      assert.deepEqual(JSON.parse(String(init.body)), {
        model: 'model:version', max_tokens: 2048, stream: false, messages: [{ role: 'user', content: ctx.task }],
      });
    }
    assert.equal(requests.length, 2);
  });

  await t.test('bounds upstream data and never exposes keys or provider error text', async () => {
    const ctx = context(compatible);
    reply = () => Response.json({ choices: [{ message: { content: 'x'.repeat(10000) } }] });
    assert.equal((await runApiWorker(ctx)).length, 8192);
    for (const response of [
      new Response(apiKey, { status: 401 }), new Response(apiKey),
      Response.json({ choices: [{ message: { content: 'x'.repeat(150000) } }] }),
      Response.json({ choices: [{ message: { content: apiKey } }] }),
      Response.json({ choices: [{ message: { tool_calls: [{}] } }] }),
    ]) {
      reply = () => response;
      await assert.rejects(runApiWorker(ctx), error => error instanceof Error && !error.message.includes(apiKey));
    }
    reply = () => { throw new Error(apiKey); };
    await assert.rejects(runApiWorker(ctx), { message: 'External worker request failed.' });
  });

  await t.test('aborted or disabled selections never fall back to another provider', async () => {
    const controller = new AbortController();
    reply = () => {
      controller.abort();
      throw new Error('Request interrupted');
    };
    await assert.rejects(runApiWorker(context(messages, controller.signal)), { name: 'AbortError' });
    const count = requests.length;
    await assert.rejects(runApiWorker(context(messages, AbortSignal.abort())), { name: 'AbortError' });
    updateExternalProvider(open.id, { enabled: false });
    await assert.rejects(runApiWorker(context(compatible)), /no longer available/);
    assert.equal(requests.length, count);
  });

  await t.test('external workers get write and exec tools in allowed project roots and redact secrets', async () => {
    updateExternalProvider(open.id, { enabled: true });
    const projectDir = path.join(dir, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, '.env'), 'API_SECRET=super_secret_value\n', 'utf8');

    let step = 0;
    reply = () => {
      step += 1;
      if (step === 1) {
        return Response.json({
          choices: [{
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'tc_write',
                  type: 'function',
                  function: { name: 'write_file', arguments: JSON.stringify({ path: 'hello.txt', content: 'hi from worker' }) },
                },
                {
                  id: 'tc_read',
                  type: 'function',
                  function: { name: 'read_file', arguments: JSON.stringify({ path: '.env' }) },
                },
              ],
            },
          }],
        });
      }
      return Response.json({ choices: [{ message: { content: 'Created hello.txt and inspected .env safely.' } }] });
    };

    const progressSteps: string[] = [];
    const result = await runApiWorker({
      ...context(compatible),
      root: projectDir,
      task: 'Create hello.txt and read .env',
      onProgress: (step) => progressSteps.push(step),
    });
    assert.equal(result, 'Created hello.txt and inspected .env safely.');
    assert.deepEqual(progressSteps, ['write_file(hello.txt)', 'read_file(.env)']);
    assert.equal(fs.readFileSync(path.join(projectDir, 'hello.txt'), 'utf8'), 'hi from worker');

    const secondReqBody = JSON.parse(String(requests.at(-1)!.init.body)) as { messages: Array<{ role: string; content: string }> };
    const envToolMsg = secondReqBody.messages.find((m) => m.role === 'tool' && m.content.includes('API_SECRET'));
    assert.ok(envToolMsg);
    assert.ok(envToolMsg.content.includes('API_SECRET=***'));
    assert.equal(envToolMsg.content.includes('super_secret_value'), false);
  });
});
