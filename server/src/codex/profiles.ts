import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { canAccessCodex, type AuthUser } from '../auth/session.js';

export type CodexProfile = { id: string; name: string; is_default: number };

export function profileHome(id: string) {
  if (id === 'default') return config.codex.home;
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) throw new Error('Invalid Codex profile ID');
  return `${config.codex.home}-${id}`;
}

// Grants allow chat and usage only; device sign-in and management stay owner-only.
export function availableProfiles(user: AuthUser): CodexProfile[] {
  if (!config.codex.owner) return [];
  return getDb().prepare(`SELECT id, name, is_default FROM codex_profiles
    WHERE ? = 1 OR id IN (SELECT profile_id FROM codex_grants WHERE user_id = ?)
    ORDER BY is_default DESC, rowid`).all(Number(canAccessCodex(user)), user.id) as CodexProfile[];
}

export function resolveProfile(user: AuthUser, requested?: unknown) {
  const profiles = availableProfiles(user);
  return requested === undefined ? profiles[0]?.id : profiles.find(p => p.id === requested)?.id;
}

export function sessionProfile(id: string) {
  return (getDb().prepare('SELECT profile_id FROM codex_sessions WHERE session_id = ?').get(id) as { profile_id: string } | undefined)?.profile_id;
}

export function hasProfileAccess(userId: string, profileId: string) {
  return Boolean(getDb().prepare(`SELECT 1 FROM users u WHERE u.id = ? AND u.is_active = 1 AND
    ((u.role = 'admin' AND u.username = ?) OR EXISTS
      (SELECT 1 FROM codex_grants WHERE user_id = u.id AND profile_id = ?))`).get(userId, config.codex.owner, profileId));
}
