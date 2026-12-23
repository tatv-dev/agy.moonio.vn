import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import cookie from '@fastify/cookie';
import Fastify from 'fastify';

await test('settings routes protect and audit cache clears and use the isolated Codex launch environment', async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-settings-')));
  const app = Fastify();
  const codexBin = path.join(tmp, 'codex-fixture');
  const profile = path.join(tmp, 'codex-profile');
  Object.assign(process.env, {
    DB_PATH: path.join(tmp, 'test.db'), DB_ENCRYPTION_KEY: 'a'.repeat(64), APP_MASTER_KEY: 'b'.repeat(64),
    AGY_BIN: 'agy-fixture', CODEX_BIN: codexBin, CODEX_OWNER: 'admin', OPENAI_API_KEY: 'private-input-fixture',
  });
  const { getDb, closeDb } = await import('../server/dist/db/index.js');
  const { hashToken } = await import('../server/dist/auth/crypto.js');
  const { registerSystemRoutes } = await import('../server/dist/system/routes.js');
  const calls = [];
  const originalExecFile = cp.execFile;
  let status = { code: 0, line: 'Logged in using ChatGPT' };
  let agyLoginStatus = { code: 2, out: '', err: 'Error: unexpected argument "login".' };
  let agyUsageStatus = { code: 0, out: 'Gemini 4\t5h\t98%\t2026-12-22T12:00:00Z', err: '' };
  cp.execFile = (bin, args, options, done) => {
    calls.push({ bin, args, options });
    const version = args.length === 1 && args[0] === '--version';
    queueMicrotask(() => {
      if (version) {
        done(null, bin === codexBin ? 'codex-cli 1.2.3' : 'agy 1.5.22', 'private-diagnostic');
        return;
      }
      if (bin === 'agy-fixture' && args[0] === 'login') {
        const error = agyLoginStatus.code ? Object.assign(new Error('private-error'), { code: agyLoginStatus.code }) : null;
        done(error, agyLoginStatus.out, `${agyLoginStatus.err}\nprivate-diagnostic`);
        return;
      }
      if (bin === 'agy-fixture' && args[0] === 'usage') {
        const error = agyUsageStatus.code ? Object.assign(new Error('private-error'), { code: agyUsageStatus.code }) : null;
        done(error, agyUsageStatus.out, `${agyUsageStatus.err}\nprivate-diagnostic`);
        return;
      }
      const error = status.code ? Object.assign(new Error('private-error'), { code: status.code }) : null;
      done(error, '', `${status.line}\nprivate-diagnostic`);
    });
    return { stdin: { on() {}, end() {} } };
  };
  syncBuiltinESMExports();
  try {
    const db = getDb();
    for (const role of ['admin', 'viewer']) {
      db.prepare('INSERT INTO users (id, username, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)').run(role, role, 'unused', role);
      db.prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, 0)').run(role, role, hashToken(`${role}-session-for-test`), Date.now() + 60_000);
    }
    await app.register(cookie);
    await registerSystemRoutes(app);
    const diagnostics = '/api/system/runtime-status';
    const inventory = '/api/system/cache';
    const clear = `${inventory}/clear`;
    function inject(url, { role = 'admin', method = 'GET', payload, origin } = {}) {
      return app.inject({ method, url, headers: { ...(role && { cookie: `agy_session=${role}-session-for-test` }), ...(origin && { origin }) }, payload });
    }
    const clearCache = id => inject(clear, { method: 'POST', payload: { id } });
    for (const url of [diagnostics, inventory, clear, '/api/system/cli-identities']) {
      const method = url === clear ? 'POST' : 'GET';
      assert.equal((await inject(url, { method, role: '' })).statusCode, 401);
      assert.equal((await inject(url, { method, role: 'viewer' })).statusCode, 403);
    }
    assert.equal((await inject('/api/system/cli-identities/check-access', { method: 'POST', role: 'viewer', payload: { runAs: '' } })).statusCode, 403);
    const idPayload = await inject('/api/system/cli-identities');
    assert.equal(idPayload.statusCode, 200);
    assert.ok(idPayload.json().serviceAccount?.label);
    assert.deepEqual(idPayload.json().current, { agy: '', codex: '' });
    const accessCheck = await inject('/api/system/cli-identities/check-access', { method: 'POST', payload: { runAs: '' } });
    assert.equal(accessCheck.statusCode, 200, accessCheck.body);
    assert.ok(Array.isArray(accessCheck.json().paths));
    assert.equal((await inject(clear, { method: 'POST', payload: { id: 'agy-version' }, origin: 'https://other.example' })).statusCode, 403);
    assert.equal((await clearCache('../codex-profile')).statusCode, 400);
    assert.equal((await inject(clear, { method: 'POST', payload: { id: 'agy-version', path: tmp } })).statusCode, 400);
    assert.equal(calls.length, 0);

    const entryCounts = res => Object.fromEntries(res.json().caches.map(({ id, entries }) => [id, entries]));
    const before = await inject(inventory);
    assert.equal(before.headers['cache-control'], 'no-store');
    assert.deepEqual(entryCounts(before), { 'agy-version': 0, 'runtime-status': 0 });

    const [response, concurrent] = await Promise.all([inject(diagnostics), inject(diagnostics)]);
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.deepEqual(response.json(), concurrent.json());
    assert.ok(Number.isFinite(Date.parse(response.json().checkedAt)));
    const states = res => res.json().runtimes.map(({ id, cli, auth }) => [id, cli, auth]);
    assert.deepEqual(states(response), [['agy', 'available', 'signed_in'], ['codex', 'available', 'unknown']]);
    assert.equal(fs.existsSync(profile), false, 'diagnostics must not initialize the Codex profile');
    assert.deepEqual(calls.map(call => [call.bin, call.args]), [
      ['agy-fixture', ['--version']],
      ['agy-fixture', ['login', '--status']],
      [codexBin, ['--version']],
      ['agy-fixture', ['usage', '--output-format', 'text']],
    ]);
    assert.deepEqual(entryCounts(await inject(inventory)), { 'agy-version': 1, 'runtime-status': 1 });

    fs.mkdirSync(profile);
    fs.writeFileSync(path.join(profile, '.agy-owner'), 'admin');
    const sentinel = path.join(profile, 'fixture-persistent');
    fs.writeFileSync(sentinel, 'untouched');
    const cleared = await clearCache('runtime-status');
    assert.equal(cleared.headers['cache-control'], 'no-store');
    assert.deepEqual(cleared.json().cleared, { id: 'runtime-status', entries: 1 });
    assert.deepEqual(entryCounts(cleared), { 'agy-version': 1, 'runtime-status': 0 });
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'untouched');
    assert.deepEqual(db.prepare('SELECT user_id, action, target FROM audit_logs').all(), [{ user_id: 'admin', action: 'system.cache_clear', target: 'runtime-status' }]);

    const ready = await inject(diagnostics);
    assert.deepEqual(states(ready), [['agy', 'available', 'signed_in'], ['codex', 'available', 'signed_in']]);
    assert.doesNotMatch(ready.body, /private-|codex-fixture|codex-profile/i);
    const login = calls.findLast(call => call.bin === codexBin && call.args.includes('login'));
    assert.deepEqual(login.args, ['-c', 'cli_auth_credentials_store="file"', 'login', 'status']);
    assert.equal(login.options.cwd, profile);
    for (const key of ['CODEX_HOME', 'HOME', 'USERPROFILE']) assert.equal(login.options.env[key], profile);
    assert.equal(login.options.env.OPENAI_API_KEY, undefined);
    assert.equal(login.options.timeout, 3000);
    assert.equal(login.options.maxBuffer, 8 * 1024);
    assert.equal(login.options.killSignal, 'SIGKILL');
    assert.equal(login.options.shell, undefined);

    for (const [code, line, expected] of [[1, 'Not logged in', 'signed_out'], [1, 'Unknown option', 'unknown'], [0, 'API key configured - private-key', 'unknown']]) {
      status = { code, line };
      await clearCache('runtime-status');
      const result = await inject(diagnostics);
      assert.equal(states(result)[1][2], expected);
      assert.doesNotMatch(result.body, /private-/);
    }

    // Verify AGY login --status and usage fallback states without leaking raw output.
    agyLoginStatus = { code: 0, out: 'Signed in as private-user', err: '' };
    await clearCache('runtime-status');
    assert.equal(states(await inject(diagnostics))[0][2], 'signed_in');

    agyLoginStatus = { code: 1, out: '', err: 'Not signed in' };
    await clearCache('runtime-status');
    assert.equal(states(await inject(diagnostics))[0][2], 'signed_out');

    agyLoginStatus = { code: 2, out: '', err: 'Error: unexpected argument "login".' };
    agyUsageStatus = { code: 1, out: '', err: 'Not signed in: private-token' };
    await clearCache('runtime-status');
    const agySignedOut = await inject(diagnostics);
    assert.equal(states(agySignedOut)[0][2], 'signed_out');
    assert.doesNotMatch(agySignedOut.body, /private-/);

    assert.deepEqual((await clearCache('agy-version')).json().cleared, { id: 'agy-version', entries: 1 });
    assert.deepEqual((await clearCache('agy-version')).json().cleared, { id: 'agy-version', entries: 0 });
    assert.deepEqual((await inject('/api/system/status')).json().agy, { available: true, version: '1.5.22' });
  } finally {
    cp.execFile = originalExecFile;
    syncBuiltinESMExports();
    await app.close();
    closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await test('clearing a running diagnostic prevents it from repopulating the cache', async () => {
  const { diagnosticCache } = await import('../server/dist/system/diagnostic-cache.js');
  let resolve;
  const cache = diagnosticCache(() => new Promise(done => { resolve = done; }));
  const inFlight = cache.get();
  await Promise.resolve();
  assert.equal(cache.clear(), 0);
  assert.equal(cache.get(), inFlight);
  resolve('stale');
  assert.equal(await inFlight, 'stale');
  assert.equal(cache.entries(), 0);
  const fresh = cache.get();
  await Promise.resolve();
  resolve('fresh');
  assert.equal(await fresh, 'fresh');
  assert.equal(cache.entries(), 1);
});
