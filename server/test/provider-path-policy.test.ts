import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('per-custom-provider blocked paths enforce workspace tools and shell commands', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-provider-policy-'));
  const projectDir = path.join(tmpDir, 'project');
  const secretsDir = path.join(projectDir, 'secrets');
  fs.mkdirSync(secretsDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'readme.txt'), 'hello', 'utf8');
  fs.writeFileSync(path.join(secretsDir, 'prod.key'), 'private-data', 'utf8');

  const prevDbPath = process.env.DB_PATH;
  const prevAllowed = process.env.ALLOWED_ROOTS;
  process.env.DB_PATH = path.join(tmpDir, 'test.sqlite');
  process.env.ALLOWED_ROOTS = projectDir;

  try {
    const { closeDb } = await import('../src/db/index.js');
    const { createExternalProvider } = await import('../src/external/store.js');
    const {
      listToolcallRuleHits,
      redactToolOutput,
    } = await import('../src/security/toolcall-redaction.js');
    const {
      addProviderBlockedPath,
      assertProviderCommandAllowed,
      assertProviderPathAllowed,
      deleteProviderBlockedPath,
      invalidateBlockedPathsCache,
      listProviderBlockedPaths,
    } = await import('../src/security/provider-path-policy.js');
    const { executeWorkspaceTool } = await import('../src/external/runtime.js');

    invalidateBlockedPathsCache();
    const providerA = createExternalProvider({
      name: 'Provider A',
      preset: 'custom',
      apiFormat: 'openai-compatible',
      baseUrl: 'https://example.com/v1',
      apiKey: 'sk-a',
      models: ['m1'],
      enabled: true,
    });
    const providerB = createExternalProvider({
      name: 'Provider B',
      preset: 'custom',
      apiFormat: 'openai-compatible',
      baseUrl: 'https://example.org/v1',
      apiKey: 'sk-b',
      models: ['m2'],
      enabled: true,
    });

    const ruleA = addProviderBlockedPath({ providerId: providerA.id, pathPattern: 'secrets' });
    const ruleAll = addProviderBlockedPath({ providerId: '*', pathPattern: '/opt/agy-control' });
    assert.equal(listProviderBlockedPaths().length, 2);

    // Provider A is blocked from secrets/; Provider B is allowed for secrets/
    assert.throws(
      () => assertProviderPathAllowed(providerA.id, path.join(secretsDir, 'prod.key'), 'secrets/prod.key'),
      /blocked for this provider/i,
    );
    assert.doesNotThrow(
      () => assertProviderPathAllowed(providerB.id, path.join(secretsDir, 'prod.key'), 'secrets/prod.key'),
    );

    // Shell command referencing /opt/agy-control/.env is blocked for all providers
    assert.throws(
      () => assertProviderCommandAllowed(providerB.id, "cut -d= -f1 /opt/agy-control/.env | sort", projectDir, projectDir, providerB.name),
      /Command blocked/i,
    );

    // executeWorkspaceTool hides secrets/ in list_dir and blocks read_file / run_command for Provider A
    const listOut = await executeWorkspaceTool(projectDir, 'list_dir', { path: '.' }, AbortSignal.timeout(5000), providerA.id);
    assert.ok(listOut.includes('readme.txt'));
    assert.equal(listOut.includes('secrets'), false);

    const readBlocked = await executeWorkspaceTool(projectDir, 'read_file', { path: 'secrets/prod.key' }, AbortSignal.timeout(5000), providerA.id);
    assert.match(readBlocked, /Error: Access denied: path is blocked/);

    const cmdBlocked = await executeWorkspaceTool(projectDir, 'run_command', { command: 'cat /opt/agy-control/.env' }, AbortSignal.timeout(5000), providerB.id, providerB.name);
    assert.match(cmdBlocked, /Error: Command blocked:/);

    // Per-provider violation counters for blocked_path and redaction rules
    const blockedHits = listToolcallRuleHits('blocked_path');
    assert.equal(blockedHits[ruleA.id]?.[0]?.provider, providerA.id);
    assert.equal(blockedHits[ruleA.id]?.[0]?.count, 2); // assertProviderPathAllowed + read_file
    assert.equal(blockedHits[ruleAll.id]?.find((h) => h.provider === 'Provider B')?.count, 2); // assertProviderCommandAllowed + run_command

    redactToolOutput('DB_PASS=secret_val', { filePath: '.env', provider: 'DeepSeek' });
    redactToolOutput('DB_PASS=other_val', { filePath: '.env', provider: 'DeepSeek' });
    redactToolOutput('clean text without secrets', { filePath: 'readme.md', provider: 'DeepSeek' });
    const redactionHits = listToolcallRuleHits('redaction');
    assert.equal(redactionHits['builtin-env-file']?.find((h) => h.provider === 'DeepSeek')?.count, 2);

    assert.equal(deleteProviderBlockedPath(ruleA.id), true);
    assert.equal(deleteProviderBlockedPath(ruleAll.id), true);
    assert.equal(listProviderBlockedPaths().length, 0);

    closeDb();
  } finally {
    if (prevDbPath === undefined) delete process.env.DB_PATH;
    else process.env.DB_PATH = prevDbPath;
    if (prevAllowed === undefined) delete process.env.ALLOWED_ROOTS;
    else process.env.ALLOWED_ROOTS = prevAllowed;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // Windows SQLite WAL handle cleanup
    }
  }
});
