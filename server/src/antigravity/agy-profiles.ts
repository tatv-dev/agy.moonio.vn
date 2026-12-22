import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { getDb } from '../db/index.js';

export const DEFAULT_AGY_PROFILE_ID = 'default';

export interface AgyProfileRecord {
  id: string;
  name: string;
  isSystem: boolean;
  isActive: boolean;
  createdAt: number;
}

function getProfilesBaseDir(): string {
  return path.join(path.dirname(path.resolve(config.dbPath)), 'agy-profiles');
}

function getProfileDir(profileId: string): string {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(profileId) || profileId === DEFAULT_AGY_PROFILE_ID) {
    throw new Error('Invalid profile ID');
  }
  return path.join(getProfilesBaseDir(), profileId);
}

function ensureProfileDirs(profileDir: string): void {
  const dirs = [
    profileDir,
    path.join(profileDir, '.config'),
    path.join(profileDir, '.cache'),
    path.join(profileDir, '.local', 'share'),
    path.join(profileDir, '.local', 'state'),
  ];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  }
}

export function getActiveAgyProfileId(): string {
  const row = getDb()
    .prepare('SELECT id FROM agy_profiles WHERE is_default = 1 LIMIT 1')
    .get() as { id: string } | undefined;
  return row?.id ?? DEFAULT_AGY_PROFILE_ID;
}

export function agyProfileExists(profileId: string): boolean {
  if (profileId === DEFAULT_AGY_PROFILE_ID) return true;
  const row = getDb().prepare('SELECT 1 FROM agy_profiles WHERE id = ?').get(profileId);
  return Boolean(row);
}

export function listAgyProfiles(): AgyProfileRecord[] {
  const rows = getDb()
    .prepare('SELECT id, name, is_default, created_at FROM agy_profiles ORDER BY created_at ASC')
    .all() as Array<{ id: string; name: string; is_default: number; created_at: number }>;
  const hasCustomDefault = rows.some((r) => r.is_default === 1);
  return [
    {
      id: DEFAULT_AGY_PROFILE_ID,
      name: 'Default (Server HOME)',
      isSystem: true,
      isActive: !hasCustomDefault,
      createdAt: 0,
    },
    ...rows.map((r) => ({
      id: r.id,
      name: r.name,
      isSystem: false,
      isActive: r.is_default === 1,
      createdAt: r.created_at,
    })),
  ];
}

export function createAgyProfile(rawName: string): AgyProfileRecord {
  const name = rawName.trim();
  if (!name || name.length > 64) {
    throw new Error('Profile name must be 1–64 characters');
  }
  const db = getDb();
  if (db.prepare('SELECT 1 FROM agy_profiles WHERE lower(name) = lower(?)').get(name)) {
    throw new Error('A profile with this name already exists');
  }
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  const now = Date.now();
  ensureProfileDirs(getProfileDir(id));
  db.prepare(
    'INSERT INTO agy_profiles (id, name, is_default, created_at, updated_at) VALUES (?, ?, 0, ?, ?)',
  ).run(id, name, now, now);
  return { id, name, isSystem: false, isActive: false, createdAt: now };
}

export function renameAgyProfile(profileId: string, rawName: string): AgyProfileRecord {
  if (profileId === DEFAULT_AGY_PROFILE_ID) {
    throw new Error('Cannot rename the default system profile');
  }
  const name = rawName.trim();
  if (!name || name.length > 64) {
    throw new Error('Profile name must be 1–64 characters');
  }
  const db = getDb();
  const existing = db
    .prepare('SELECT id, is_default, created_at FROM agy_profiles WHERE id = ?')
    .get(profileId) as { id: string; is_default: number; created_at: number } | undefined;
  if (!existing) {
    throw new Error('AGY profile not found');
  }
  if (db.prepare('SELECT 1 FROM agy_profiles WHERE lower(name) = lower(?) AND id != ?').get(name, profileId)) {
    throw new Error('A profile with this name already exists');
  }
  db.prepare('UPDATE agy_profiles SET name = ?, updated_at = ? WHERE id = ?').run(name, Date.now(), profileId);
  return {
    id: existing.id,
    name,
    isSystem: false,
    isActive: existing.is_default === 1,
    createdAt: existing.created_at,
  };
}

export function setActiveAgyProfile(profileId: string): string {
  if (!agyProfileExists(profileId)) {
    throw new Error('AGY profile not found');
  }
  const db = getDb();
  const now = Date.now();
  db.transaction(() => {
    db.prepare('UPDATE agy_profiles SET is_default = 0, updated_at = ? WHERE is_default = 1').run(now);
    if (profileId !== DEFAULT_AGY_PROFILE_ID) {
      db.prepare('UPDATE agy_profiles SET is_default = 1, updated_at = ? WHERE id = ?').run(now, profileId);
    }
  })();
  return profileId;
}

export function deleteAgyProfile(profileId: string): void {
  if (profileId === DEFAULT_AGY_PROFILE_ID) {
    throw new Error('Cannot delete the default system profile');
  }
  const db = getDb();
  const existing = db.prepare('SELECT id FROM agy_profiles WHERE id = ?').get(profileId);
  if (!existing) {
    throw new Error('AGY profile not found');
  }
  db.transaction(() => {
    db.prepare('UPDATE users SET agy_profile_id = NULL WHERE agy_profile_id = ?').run(profileId);
    db.prepare('DELETE FROM agy_project_profiles WHERE profile_id = ?').run(profileId);
    db.prepare('DELETE FROM agy_profiles WHERE id = ?').run(profileId);
  })();
  try {
    fs.rmSync(getProfileDir(profileId), { recursive: true, force: true });
  } catch {
    // Non-fatal cleanup failure
  }
}

export function getUserAgyProfileId(userId: string): string {
  const row = getDb()
    .prepare('SELECT agy_profile_id FROM users WHERE id = ?')
    .get(userId) as { agy_profile_id: string | null } | undefined;
  const assigned = row?.agy_profile_id;
  if (assigned && agyProfileExists(assigned)) return assigned;
  return getActiveAgyProfileId();
}

export type AgyRoutingFallback = 'user' | 'workspace';

function getAgyRoutingFallback(): AgyRoutingFallback {
  const row = getDb().prepare('SELECT fallback FROM agy_routing_settings WHERE id = 1').get() as
    { fallback: AgyRoutingFallback } | undefined;
  return row?.fallback ?? 'user';
}

export function getAgyRouting() {
  const assignments = getDb().prepare('SELECT project_id AS projectId, profile_id AS profileId FROM agy_project_profiles')
    .all() as Array<{ projectId: string; profileId: string }>;
  return { fallback: getAgyRoutingFallback(), assignments };
}

export function setAgyRoutingFallback(fallback: AgyRoutingFallback): void {
  getDb().prepare('INSERT INTO agy_routing_settings (id, fallback) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET fallback = excluded.fallback').run(fallback);
}

export function setProjectsAgyProfile(projectIds: string[], profileId: string | null): void {
  const db = getDb();
  db.transaction(() => {
    if (profileId === null) {
      const clear = db.prepare('DELETE FROM agy_project_profiles WHERE project_id = ?');
      for (const id of projectIds) clear.run(id);
    } else {
      const assign = db.prepare('INSERT INTO agy_project_profiles (project_id, profile_id) VALUES (?, ?) ON CONFLICT(project_id) DO UPDATE SET profile_id = excluded.profile_id');
      for (const id of projectIds) assign.run(id, profileId);
    }
  })();
}

export function getProjectAgyProfileId(userId: string, projectId?: string): string {
  if (projectId) {
    const row = getDb().prepare('SELECT profile_id FROM agy_project_profiles WHERE project_id = ?').get(projectId) as
      { profile_id: string } | undefined;
    if (row && agyProfileExists(row.profile_id)) return row.profile_id;
  }
  return getAgyRoutingFallback() === 'user' ? getUserAgyProfileId(userId) : getActiveAgyProfileId();
}

export function getAgyProfileEnv(profileId?: string | null): NodeJS.ProcessEnv {
  const resolvedId = profileId ?? getActiveAgyProfileId();
  if (!agyProfileExists(resolvedId)) throw new Error('The selected AGY profile no longer exists. Start a new session.');
  if (resolvedId === DEFAULT_AGY_PROFILE_ID) {
    return { ...process.env };
  }
  const profileDir = getProfileDir(resolvedId);
  ensureProfileDirs(profileDir);
  return {
    ...process.env,
    HOME: profileDir,
    USERPROFILE: profileDir,
    XDG_CONFIG_HOME: path.join(profileDir, '.config'),
    XDG_DATA_HOME: path.join(profileDir, '.local', 'share'),
    XDG_CACHE_HOME: path.join(profileDir, '.cache'),
    XDG_STATE_HOME: path.join(profileDir, '.local', 'state'),
  };
}
