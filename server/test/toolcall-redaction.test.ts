import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('toolcall redaction masks git config tokens, .env RHS values, and custom patterns', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-redact-')));
  Object.assign(process.env, {
    DB_PATH: path.join(root, 'test.db'),
    DB_ENCRYPTION_KEY: 'a'.repeat(64),
    APP_MASTER_KEY: 'b'.repeat(64),
    ALLOWED_ROOTS: root,
  });
  const { closeDb } = await import('../src/db/index.js');
  const {
    createRedactionRule,
    deleteRedactionRule,
    invalidateRedactionCache,
    listRedactionRules,
    redactToolOutput,
    redactToolPayload,
    updateRedactionRule,
  } = await import('../src/security/toolcall-redaction.js');

  t.after(() => {
    invalidateRedactionCache();
    closeDb();
    fs.rmSync(root, { recursive: true, force: true });
  });

  invalidateRedactionCache();
  const initial = listRedactionRules();
  assert.equal(initial.length, 4);
  assert.ok(initial.every(r => r.enabled && r.isBuiltin));

  // 1. Git config tokens & credentials
  const gitConfigSample = [
    '[remote "origin"]',
    '\turl = https://octocat:ghp_SuperSecretToken123@github.com/org/repo.git',
    '[remote "backup"]',
    '\turl = https://x-access-token@github.com/org/backup.git',
    '[http "https://github.com/"]',
    '\textraheader = AUTHORIZATION: basic dXNlcjpwYXNz',
    '[credential]',
    '\ttoken = secret_value_here',
  ].join('\n');

  const redactedGit = redactToolOutput(gitConfigSample, { filePath: '.git/config' });
  assert.match(redactedGit, /https:\/\/octocat:\*\*\*@github\.com/);
  assert.match(redactedGit, /https:\/\/\*\*\*@github\.com/);
  assert.match(redactedGit, /extraheader = \*\*\*/);
  assert.match(redactedGit, /token = \*\*\*/);
  assert.doesNotMatch(redactedGit, /ghp_SuperSecretToken123|x-access-token|dXNlcjpwYXNz|secret_value_here/);

  // 2. .env right-hand side masking (including numbered read_file & search_files output)
  const envSample = [
    '1: # Database credentials',
    '2: DB_PASSWORD=my-super-secret-pass',
    '3: export API_KEY="sk-1234567890"',
    '4: EMPTY_VAR=',
    '5: APP_URL=https://api.example.com?key=abc',
  ].join('\n');

  const redactedEnv = redactToolOutput(envSample, { filePath: '.env.production', toolName: 'read_file' });
  assert.match(redactedEnv, /1: # Database credentials/);
  assert.match(redactedEnv, /2: DB_PASSWORD=\*\*\*/);
  assert.match(redactedEnv, /3: export API_KEY=\*\*\*/);
  assert.match(redactedEnv, /4: EMPTY_VAR=/);
  assert.match(redactedEnv, /5: APP_URL=\*\*\*/);
  assert.doesNotMatch(redactedEnv, /my-super-secret-pass|sk-1234567890|api\.example\.com/);

  const searchOutput = [
    '.env:4: SECRET_TOKEN=topsecret999',
    'src/app.ts:10: const SECRET_TOKEN = process.env.SECRET_TOKEN;',
  ].join('\n');
  const redactedSearch = redactToolOutput(searchOutput, { toolName: 'search_files' });
  assert.match(redactedSearch, /\.env:4: SECRET_TOKEN=\*\*\*/);
  assert.match(redactedSearch, /src\/app\.ts:10: const SECRET_TOKEN = process\.env\.SECRET_TOKEN;/);
  assert.doesNotMatch(redactedSearch, /topsecret999/);

  // 2b. Suffix *.env files such as deploy/env/orchestrator.env
  const suffixEnv = '1: TICKETD_TOKEN=super_secret_orchestrator_tok\n2: API_HOST=internal.local';
  const redactedSuffixEnv = redactToolOutput(suffixEnv, { filePath: 'deploy/env/orchestrator.env', toolName: 'read_file' });
  assert.match(redactedSuffixEnv, /1: TICKETD_TOKEN=\*\*\*/);
  assert.match(redactedSuffixEnv, /2: API_HOST=\*\*\*/);
  assert.doesNotMatch(redactedSuffixEnv, /super_secret_orchestrator_tok|internal\.local/);

  // 3. run_command output & ACP payload redaction
  const cmdOut = redactToolOutput('JWT_SECRET=dont_leak_this', { command: 'cat .env', toolName: 'run_command' });
  assert.equal(cmdOut, 'JWT_SECRET=***');

  const payload = redactToolPayload({
    locations: [{ path: '.env' }],
    content: [{ type: 'text', text: 'STRIPE_KEY=sk_live_secret' }],
    rawOutput: { stdout: 'STRIPE_KEY=sk_live_secret', stderr: '' },
  });
  assert.equal((payload.content as Array<{ text: string }>)[0].text, 'STRIPE_KEY=***');
  assert.equal((payload.rawOutput as { stdout: string }).stdout, 'STRIPE_KEY=***');

  // 4. Custom rules CRUD, validation, and toggle
  assert.throws(() => createRedactionRule({ name: 'Bad regex', scope: 'custom', valuePattern: '[' }), /Invalid regex/);
  const custom = createRedactionRule({
    name: 'Stripe keys',
    scope: 'custom',
    pathPattern: '',
    valuePattern: 'sk_live_[A-Za-z0-9]+',
    replacement: '***',
  });
  assert.equal(redactToolOutput('key=sk_live_987654', { filePath: 'src/config.ts' }), 'key=***');

  updateRedactionRule(custom.id, { enabled: false });
  assert.equal(redactToolOutput('key=sk_live_987654', { filePath: 'src/config.ts' }), 'key=sk_live_987654');

  assert.throws(() => deleteRedactionRule('builtin-env-file'), /Built-in/);
  assert.equal(deleteRedactionRule(custom.id), true);

  // 5. Built-in private_key & db_uri rules (MariaDB, MySQL, Postgres, SQL/MSSQL, MongoDB, Redis, ADO.NET)
  const pem = [
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ==',
    'secret-key-body-line',
    '-----END OPENSSH PRIVATE KEY-----',
  ].join('\n');
  const redactedPem = redactToolOutput(pem, { filePath: 'deploy/id_ed25519' });
  assert.match(redactedPem, /-----BEGIN OPENSSH PRIVATE KEY-----\n\*\*\*\n-----END OPENSSH PRIVATE KEY-----/);
  assert.doesNotMatch(redactedPem, /secret-key-body-line/);

  const dbLines = [
    'mariadb://root:maria_pass@127.0.0.1:3306/app',
    'mysql://admin:mysql_pass@db.internal:3306/prod',
    'postgres://pguser:pg_pass@localhost:5432/main',
    'postgresql://pg2:pg2_pass@localhost:5432/main',
    'mssql://sa:mssql_pass@10.0.0.5:1433/erp',
    'sqlserver://sa:sqlsrv_pass@10.0.0.5:1433/erp',
    'sql://app:sql_pass@10.0.0.6:3306/db',
    'mongodb+srv://mongo:mongo_pass@cluster.example.net/app',
    'redis://:redis_pass@cache:6379/0',
    'Server=10.0.0.5;Database=erp;User Id=sa;Password=ado_secret_pass;',
  ].join('\n');
  const redactedDbs = redactToolOutput(dbLines, { filePath: 'config/databases.yml' });
  for (const secret of ['maria_pass', 'mysql_pass', 'pg_pass', 'pg2_pass', 'mssql_pass', 'sqlsrv_pass', 'sql_pass', 'mongo_pass', 'redis_pass', 'ado_secret_pass']) {
    assert.equal(redactedDbs.includes(secret), false, `Expected ${secret} to be masked`);
  }
  assert.match(redactedDbs, /mariadb:\/\/root:\*\*\*@127\.0\.0\.1:3306\/app/);
  assert.match(redactedDbs, /postgres:\/\/pguser:\*\*\*@localhost:5432\/main/);
  assert.match(redactedDbs, /Password=\*\*\*;/);
});
