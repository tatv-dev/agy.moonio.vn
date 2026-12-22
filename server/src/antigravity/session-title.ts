import { getDb } from '../db/index.js';

const DEFAULT_TITLE_RE = /^Session \d{2}:\d{2}$/;

export function isDefaultSessionTitle(title: string | null | undefined): boolean {
  const trimmed = title?.trim() ?? '';
  return !trimmed || trimmed === 'New conversation' || DEFAULT_TITLE_RE.test(trimmed);
}

export function deriveSessionTitle(text: string, attachmentNames: string[] = []): string | null {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned) {
    return cleaned.length > 70 ? `${cleaned.slice(0, 69).trimEnd()}…` : cleaned;
  }
  if (attachmentNames.length > 0) {
    const label = `Attached ${attachmentNames.join(', ')}`.replace(/\s+/g, ' ').trim();
    return label.length > 70 ? `${label.slice(0, 69).trimEnd()}…` : label;
  }
  return null;
}

export function maybeAutoTitleSession(sessionId: string, text: string, attachmentNames: string[] = []): string | null {
  const db = getDb();
  const row = db.prepare('SELECT title FROM agent_sessions WHERE id = ?').get(sessionId) as { title?: string } | undefined;
  if (!row || !isDefaultSessionTitle(row.title)) return null;
  const nextTitle = deriveSessionTitle(text, attachmentNames);
  if (!nextTitle) return null;
  db.prepare('UPDATE agent_sessions SET title = ?, updated_at = ? WHERE id = ?').run(nextTitle, Date.now(), sessionId);
  return nextTitle;
}

export function updateSessionTitle(sessionId: string, rawTitle: string): string | null {
  const cleaned = rawTitle.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!cleaned) return null;
  getDb().prepare('UPDATE agent_sessions SET title = ?, updated_at = ? WHERE id = ?').run(cleaned, Date.now(), sessionId);
  return cleaned;
}
