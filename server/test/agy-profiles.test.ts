import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('AGY profiles isolate HOME/XDG directories, switch active default, and clean up on delete', async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-profiles-')));

  Object.assign(process.env, {
    DB_PATH: path.join(tmp, 'test.db'),
    DB_ENCRYPTION_KEY: 'a'.repeat(64),
    APP_MASTER_KEY: 'b'.repeat(64),
    ALLOWED_ROOTS: tmp,
    CODEX_OWNER: '',
  });

  const { getDb, closeDb } = await import('../src/db/index.js');
  const {
    DEFAULT_AGY_PROFILE_ID,
    createAgyProfile,
    deleteAgyProfile,
    getActiveAgyProfileId,
    getAgyProfileEnv,
    getUserAgyProfileId,
    listAgyProfiles,
    setActiveAgyProfile,
  } = await import('../src/antigravity/agy-profiles.js');

  try {
    const db = getDb();
  const now = Date.now();
  db.prepare(
    'INSERT INTO users (id, username, password_hash, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
  ).run('u1', 'dev1', 'unused', 'viewer', now, now);

  assert.equal(getActiveAgyProfileId(), DEFAULT_AGY_PROFILE_ID);
  assert.equal(listAgyProfiles().length, 1);

  const work = createAgyProfile('Work');
  const personal = createAgyProfile('Personal');
  assert.equal(listAgyProfiles().length, 3);

  const workEnv = getAgyProfileEnv(work.id);
  const personalEnv = getAgyProfileEnv(personal.id);
  assert.notEqual(workEnv.HOME, personalEnv.HOME);
  assert.ok(workEnv.HOME && fs.existsSync(workEnv.HOME));
  assert.ok(workEnv.XDG_CONFIG_HOME && fs.existsSync(workEnv.XDG_CONFIG_HOME));

  // Switch active default to Work
  setActiveAgyProfile(work.id);
  assert.equal(getActiveAgyProfileId(), work.id);
  assert.equal(getUserAgyProfileId('u1'), work.id);

  // Assign Personal explicitly to u1
  db.prepare('UPDATE users SET agy_profile_id = ? WHERE id = ?').run(personal.id, 'u1');
  assert.equal(getUserAgyProfileId('u1'), personal.id);

    // Deleting Personal removes its sandbox dir and falls u1 back to active default (Work)
    deleteAgyProfile(personal.id);
    assert.equal(fs.existsSync(personalEnv.HOME!), false);
    assert.equal(getUserAgyProfileId('u1'), work.id);
  } finally {
    closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
