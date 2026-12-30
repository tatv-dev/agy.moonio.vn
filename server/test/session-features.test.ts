import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

function runGit(cwd: string, args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
}

test('compaction, /init guide, and /rewind checkpoints (preserving .env)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-session-features-'));
  const projectDir = path.join(tmpDir, 'repo');
  const dbPath = path.join(tmpDir, 'test.sqlite');
  fs.mkdirSync(projectDir, { recursive: true });

  // Initialize a real git repo with .env gitignored
  runGit(projectDir, ['init']);
  runGit(projectDir, ['config', 'user.email', 'test@example.com']);
  runGit(projectDir, ['config', 'user.name', 'Test User']);
  fs.writeFileSync(path.join(projectDir, '.gitignore'), '.env\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, '.env'), 'SECRET_KEY=keep-me-safe\n', 'utf8');
  fs.writeFileSync(
    path.join(projectDir, 'package.json'),
    JSON.stringify({ name: 'demo-app', scripts: { test: 'node --test', build: 'tsc' } }),
    'utf8',
  );
  fs.writeFileSync(path.join(projectDir, 'tsconfig.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'app.txt'), 'v1\n', 'utf8');
  runGit(projectDir, ['add', '.gitignore', 'package.json', 'tsconfig.json', 'app.txt']);
  runGit(projectDir, ['commit', '-m', 'init']);

  const prevDbPath = process.env.DB_PATH;
  const prevAllowed = process.env.ALLOWED_ROOTS;
  process.env.DB_PATH = dbPath;
  process.env.ALLOWED_ROOTS = tmpDir;

  try {
    const { getDb, closeDb, recordSessionUsage } = await import('../src/db/index.js');
    const { compactSession, computeContextUsage } = await import('../src/antigravity/session-compaction.js');
    const { consumeSessionHandoff } = await import('../src/antigravity/session-handoff.js');
    const { scanProjectForInit, writeInitGuide } = await import('../src/projects/init-guide.js');
    const { captureTurnCheckpoint, listSessionCheckpoints, rewindSessionToCheckpoint } = await import(
      '../src/antigravity/session-checkpoints.js'
    );

    const db = getDb();
    const now = Date.now();
    const userId = 'u-test';
    const projectId = 'p-test';
    const sessionId = 's-test';

    db.prepare(
      `INSERT INTO users (id, username, password_hash, role, created_at, updated_at)
       VALUES (?, 'tester', 'hash', 'admin', ?, ?)`,
    ).run(userId, now, now);
    db.prepare(
      `INSERT INTO projects (id, name, root_path, created_at)
       VALUES (?, 'demo-app', ?, ?)`,
    ).run(projectId, projectDir, now);
    db.prepare(
      `INSERT INTO agent_sessions (id, project_id, user_id, title, mode, status, created_at, updated_at)
       VALUES (?, ?, ?, 'Test Session', 'acp', 'idle', ?, ?)`,
    ).run(sessionId, projectId, userId, now, now);

    // 1. /init scan & write
    const scan = scanProjectForInit(projectDir, 'AGENTS.md');
    assert.equal(scan.projectName, 'repo');
    assert.ok(scan.detectedStack.includes('TypeScript'));
    assert.ok(scan.draftContent.includes('repo'));
    assert.ok(scan.draftContent.includes('node --test'));
    const written = writeInitGuide(projectDir, 'AGENTS.md', scan.draftContent);
    assert.ok(fs.existsSync(written.path));
    assert.throws(() => writeInitGuide(projectDir, '../evil.md' as 'AGENTS.md', 'bad'));

    // 2. Turn checkpoints + /rewind
    const msg1Id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO agent_messages (id, agent_session_id, role, content_json, created_at)
       VALUES (?, ?, 'user', ?, ?)`,
    ).run(msg1Id, sessionId, JSON.stringify({ text: 'First turn prompt' }), now + 10);
    const cp1 = captureTurnCheckpoint({
      sessionId,
      projectRoot: projectDir,
      messageId: msg1Id,
      userPrompt: 'First turn prompt',
    });
    assert.ok(cp1 && cp1.turnIndex === 1 && cp1.hasCodeSnapshot);

    // Assistant reply + turn 2 edits
    db.prepare(
      `INSERT INTO agent_messages (id, agent_session_id, role, content_json, created_at)
       VALUES (?, ?, 'assistant', ?, ?)`,
    ).run(crypto.randomUUID(), sessionId, JSON.stringify({ text: 'Updated app.txt to v2' }), now + 20);
    fs.writeFileSync(path.join(projectDir, 'app.txt'), 'v2\n', 'utf8');
    fs.writeFileSync(path.join(projectDir, 'temp-after.txt'), 'remove me on rewind\n', 'utf8');

    const msg2Id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO agent_messages (id, agent_session_id, role, content_json, created_at)
       VALUES (?, ?, 'user', ?, ?)`,
    ).run(msg2Id, sessionId, JSON.stringify({ text: 'Second turn prompt' }), now + 30);
    captureTurnCheckpoint({
      sessionId,
      projectRoot: projectDir,
      messageId: msg2Id,
      userPrompt: 'Second turn prompt',
    });

    const cps = listSessionCheckpoints(sessionId);
    assert.equal(cps.length, 2);

    // 3. Compaction + context usage + handoff (last_context_tokens tracks single-call context, not cumulative)
    recordSessionUsage(sessionId, { addInputTokens: 10_000 });
    recordSessionUsage(sessionId, { addInputTokens: 10_000 });
    recordSessionUsage(sessionId, { addInputTokens: 10_000 });
    const beforeUsage = computeContextUsage(sessionId);
    assert.equal(beforeUsage.activeMessageCount, 3);
    assert.equal(beforeUsage.usedTokens, 10_000);

    const compactRes = await compactSession({
      sessionId,
      user: { id: userId, username: 'tester', role: 'admin', status: 'active' } as never,
      instructions: 'Focus on app.txt changes',
      auto: true,
    });
    assert.equal(compactRes.compacted, true);
    assert.equal(compactRes.compactedMessageCount, 3);
    assert.equal(compactRes.contextUsage.hasCompactedSummary, true);
    assert.equal(compactRes.contextUsage.activeMessageCount, 0);
    assert.ok(compactRes.contextUsage.usedTokens < 10_000);

    const compactionMsg = db
      .prepare("SELECT content_json FROM agent_messages WHERE agent_session_id = ? AND role = 'system' ORDER BY created_at DESC LIMIT 1")
      .get(sessionId) as { content_json: string } | undefined;
    assert.ok(compactionMsg);
    const parsedMarker = JSON.parse(compactionMsg.content_json) as { auto?: boolean; text?: string };
    assert.equal(parsedMarker.auto, true);
    assert.ok(parsedMarker.text?.startsWith('Auto-compacted'));

    const handoff = consumeSessionHandoff(sessionId);
    assert.ok(handoff.includes('Compacted Session Context'));
    assert.ok(handoff.includes('Focus on app.txt changes'));

    // 4. Rewind to checkpoint 1 (restores app.txt to v1, removes temp-after.txt, preserves .env)
    const rewound = rewindSessionToCheckpoint({
      sessionId,
      checkpointId: cp1!.id,
      projectRoot: projectDir,
      restoreFiles: true,
    });
    assert.equal(rewound.rewoundToTurn, 1);
    assert.equal(rewound.restoredFiles, true);
    assert.equal(fs.readFileSync(path.join(projectDir, 'app.txt'), 'utf8').trim(), 'v1');
    assert.equal(fs.existsSync(path.join(projectDir, 'temp-after.txt')), false);
    assert.equal(fs.readFileSync(path.join(projectDir, '.env'), 'utf8'), 'SECRET_KEY=keep-me-safe\n');

    // 5. /learn: saveSessionLesson creates and appends under ## Learned Conventions
    const { saveSessionLesson } = await import('../src/antigravity/session-learn.js');
    const saved1 = saveSessionLesson({
      projectRoot: projectDir,
      targetFile: 'AGENTS.md',
      content: '- Always run `npm test` before pushing.',
    });
    assert.equal(saved1.targetFile, 'AGENTS.md');
    assert.equal(saved1.appended, true); // AGENTS.md was created by writeInitGuide above
    const saved2 = saveSessionLesson({
      projectRoot: projectDir,
      targetFile: 'AGENTS.md',
      content: '- Keep .env keys redacted.',
    });
    assert.equal(saved2.appended, true);
    const agentsContent = fs.readFileSync(path.join(projectDir, 'AGENTS.md'), 'utf8');
    assert.ok(agentsContent.includes('## Learned Conventions'));
    assert.ok(agentsContent.includes('Always run `npm test` before pushing.'));
    assert.ok(agentsContent.includes('Keep .env keys redacted.'));

    // 6. Verification hook: passing & failing command + redaction
    const { runProjectVerification } = await import('../src/projects/verify-hook.js');
    const passVerify = await runProjectVerification(projectDir, 'node -e "console.log(\'mysql://admin:secret_123@localhost:3306/app\')"');
    assert.equal(passVerify.ok, true);
    assert.equal(passVerify.exitCode, 0);
    assert.ok(passVerify.output.includes('mysql://admin:***@localhost:3306/app'));
    assert.ok(!passVerify.output.includes('secret_123'));

    const failVerify = await runProjectVerification(projectDir, 'node -e "process.exit(2)"');
    assert.equal(failVerify.ok, false);
    assert.equal(failVerify.exitCode, 2);

    // 7. DB columns for server-synced auto-compact & project verification hook
    const userPrefRow = db
      .prepare('SELECT auto_compact_enabled, auto_compact_threshold FROM users WHERE id = ?')
      .get(userId) as { auto_compact_enabled: number; auto_compact_threshold: number };
    assert.equal(userPrefRow.auto_compact_enabled, 1);
    assert.equal(userPrefRow.auto_compact_threshold, 85);

    const projectHookRow = db
      .prepare('SELECT verify_command, auto_verify FROM projects WHERE id = ?')
      .get(projectId) as { verify_command: string; auto_verify: number };
    assert.equal(projectHookRow.verify_command, '');
    assert.equal(projectHookRow.auto_verify, 0);

    closeDb();
  } finally {
    if (prevDbPath === undefined) delete process.env.DB_PATH;
    else process.env.DB_PATH = prevDbPath;
    if (prevAllowed === undefined) delete process.env.ALLOWED_ROOTS;
    else process.env.ALLOWED_ROOTS = prevAllowed;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // Windows may briefly hold SQLite WAL handle on temp cleanup
    }
  }
});
