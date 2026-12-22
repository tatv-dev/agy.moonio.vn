import type { AuthUser } from '../auth/session.js';
import { getDb } from '../db/index.js';

export function canUserAccessProject(user: Pick<AuthUser, 'id' | 'role'>, projectId: string): boolean {
  if (user.role === 'admin') return true;
  if (!projectId) return false;
  const row = getDb()
    .prepare('SELECT 1 FROM user_project_access WHERE user_id = ? AND project_id = ?')
    .get(user.id, projectId);
  return Boolean(row);
}

export function listUserProjectIds(userId: string): string[] {
  const rows = getDb()
    .prepare('SELECT project_id FROM user_project_access WHERE user_id = ? ORDER BY created_at ASC')
    .all(userId) as Array<{ project_id: string }>;
  return rows.map((r) => r.project_id);
}

export function setUserProjectIds(userId: string, projectIds: string[]): string[] {
  const db = getDb();
  const uniqueIds = [...new Set(projectIds.filter((id) => typeof id === 'string' && id.trim().length > 0))];
  const now = Date.now();
  const existingProjects = uniqueIds.length
    ? (db
        .prepare(`SELECT id FROM projects WHERE id IN (${uniqueIds.map(() => '?').join(',')})`)
        .all(...uniqueIds) as Array<{ id: string }>)
        .map((r) => r.id)
    : [];

  db.transaction(() => {
    db.prepare('DELETE FROM user_project_access WHERE user_id = ?').run(userId);
    const insert = db.prepare('INSERT INTO user_project_access (user_id, project_id, created_at) VALUES (?, ?, ?)');
    for (const pid of existingProjects) {
      insert.run(userId, pid, now);
    }
  })();

  return existingProjects;
}
