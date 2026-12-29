import assert from 'node:assert/strict';
import { request, type OutgoingHttpHeaders } from 'node:http';
import test from 'node:test';
import { createDelegationMcp } from '../src/orchestration/mcp.js';

type Config = Awaited<ReturnType<typeof createDelegationMcp>>['config'];
const rpc = (method: string, params: unknown = {}) => ({ jsonrpc: '2.0', id: 0, method, params });
const invoke = (name: string, args?: unknown) => rpc('tools/call', { name, arguments: args });

function send(config: Config, body: unknown, headers: OutgoingHttpHeaders = {}, method = 'POST') {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const req = request(config.url, {
      method, agent: false,
      headers: {
        'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json, text/event-stream',
        ...Object.fromEntries(config.headers.map(({ name, value }) => [name, value])), ...headers,
      },
    }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { data += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        try { resolve({ status: res.statusCode!, body: data ? JSON.parse(data) : undefined }); }
        catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
}

test('MCP initializes, acknowledges notifications and exposes only the six delegation tools', async t => {
  const calls: unknown[] = [];
  const { config, close } = await createDelegationMcp(async (name, args) => {
    calls.push([name, args]);
    return { name, args };
  });
  t.after(close);
  const init = await send(config, { ...rpc('initialize', { protocolVersion: '2025-06-18' }), id: 'init' });
  assert.equal(init.status, 200);
  assert.deepEqual(init.body, { jsonrpc: '2.0', id: 'init', result: {
    protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: config.name, version: '1.0.0' },
  } });
  assert.deepEqual(await send(config, { jsonrpc: '2.0', method: 'notifications/initialized' }),
    { status: 202, body: undefined });
  assert.deepEqual((await send(config, rpc('ping'))).body, { jsonrpc: '2.0', id: 0, result: {} });
  const examples = {
    list_available_models: {},
    spawn_subagent: { model: 'local:exact-ID', task: 'Review this proposal' },
    get_subagent_status: { id: 'w1' },
    get_subagent_result: { id: 'w1' },
    send_subagent_message: { id: 'w1', message: 'Résumé 👋' },
    cancel_subagent: { id: 'w1' },
  };
  const { tools } = (await send(config, rpc('tools/list'), { 'MCP-Protocol-Version': '2025-06-18' })).body.result;
  assert.deepEqual(tools.map((tool: { name: string }) => tool.name), Object.keys(examples));
  for (const [index, [name, args]] of Object.entries(examples).entries()) {
    const schema = tools[index].inputSchema;
    assert.deepEqual(schema.required, Object.keys(args));
    assert.equal(schema.additionalProperties, false);
    for (const key of Object.keys(args)) assert.equal(schema.properties[key].type, 'string');
    const reply = await send(config, invoke(name, index ? args : undefined));
    assert.deepEqual(reply.body.result.content, [{ type: 'text', text: JSON.stringify({ name, args }) }]);
  }
  assert.deepEqual(calls, Object.entries(examples));
});

test('MCP restricts each listener to its own bearer, exact Host and non-browser requests', async t => {
  let calls = 0;
  const mock = async () => ++calls;
  const { config, close } = await createDelegationMcp(mock);
  t.after(close);
  const other = await createDelegationMcp(mock);
  t.after(other.close);
  assert.equal(config.type, 'http');
  assert.match(config.url, /^http:\/\/127\.0\.0\.1:[1-9]\d*\/mcp$/);
  assert.equal(config.headers[0].name, 'Authorization');
  assert.match(config.headers[0].value, /^Bearer [\w-]{43}$/);
  assert.notEqual(config.headers[0].value, other.config.headers[0].value);
  const body = invoke('list_available_models');
  assert.equal((await send({ ...config, headers: [] }, body)).status, 401);
  assert.equal((await send({ ...config, headers: other.config.headers }, body)).status, 401);
  assert.equal((await send(config, body, { Host: 'other.example' })).status, 403);
  assert.equal((await send(config, body, { Host: '127.0.0.1' })).status, 403);
  for (const Origin of ['null', 'https://other.example', new URL(config.url).origin]) {
    assert.equal((await send(config, body, { Origin })).status, 403);
  }
  assert.equal((await send({ ...config, url: config.url + '?extra' }, body)).status, 404);
  assert.equal((await send(config, undefined, {}, 'GET')).status, 405);
  assert.equal((await send(config, body, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await send(config, body, { 'MCP-Protocol-Version': 'unsupported' })).status, 400);
  assert.equal(calls, 0);
  close();
  close();
  await assert.rejects(send(config, body));
  assert.equal((await send(other.config, body)).status, 200);
  assert.equal(calls, 1);
});

test('MCP rejects malformed requests, oversized payloads and undeclared tool inputs before dispatch', async t => {
  let calls = 0;
  const { config, close } = await createDelegationMcp(async () => ++calls);
  t.after(close);
  assert.equal((await send(config, '{')).body.error.code, -32700);
  assert.equal((await send(config, {})).body.error.code, -32600);
  assert.equal((await send(config, rpc('unknown'))).body.error.code, -32601);
  assert.equal((await send(config, 'x'.repeat(1024 * 1024 + 1))).status, 413);
  for (const body of [
    invoke('toString'), invoke('list_available_models', { extra: true }), invoke('list_available_models', null),
    invoke('spawn_subagent', { task: 'missing model' }), invoke('get_subagent_status', { id: 1 }),
    invoke('send_subagent_message', { id: 'id', message: ' ' }), invoke('cancel_subagent', ['id']),
  ]) assert.equal((await send(config, body)).body.error.code, -32602);
  assert.equal((await send(config, { ...invoke('list_available_models'), id: undefined })).status, 202);
  assert.equal(calls, 0);
});

test('MCP waits for results without blocking ping and keeps callback exceptions private', async t => {
  let finish!: (text: string) => void;
  const pending = new Promise<string>(resolve => { finish = resolve; });
  let started!: () => void;
  const waiting = new Promise<void>(resolve => { started = resolve; });
  const { config, close } = await createDelegationMcp(async name => {
    if (name !== 'get_subagent_result') throw new Error('private provider detail');
    started();
    return pending;
  });
  t.after(close);
  const reply = send(config, invoke('get_subagent_result', { id: 'w1' }));
  await waiting;
  assert.equal((await send(config, rpc('ping'))).status, 200);
  finish('Proposal');
  assert.deepEqual((await reply).body.result.content, [{ type: 'text', text: 'Proposal' }]);
  const failure = await send(config, invoke('list_available_models'));
  assert.equal(failure.body.result.isError, true);
  assert.doesNotMatch(JSON.stringify(failure.body), /private provider detail/);
});
