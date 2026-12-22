import { getDb } from '../db/index.js';

const pendingHandoff = new Set<string>();
const MAX_HANDOFF_MESSAGES = 24;
const MAX_HANDOFF_CHARS = 12_000;

export function markSessionHandoff(sessionId: string): void {
  pendingHandoff.add(sessionId);
}

export function clearSessionHandoff(sessionId: string): void {
  pendingHandoff.delete(sessionId);
}

export function consumeSessionHandoff(sessionId: string): string {
  if (!pendingHandoff.has(sessionId)) return '';
  pendingHandoff.delete(sessionId);

  const db = getDb();
  const rows = db
    .prepare(
      `SELECT role, content_json
       FROM agent_messages
       WHERE agent_session_id = ? AND role IN ('user', 'assistant')
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(sessionId, MAX_HANDOFF_MESSAGES) as Array<{ role: string; content_json: string }>;

  if (!rows.length) return '';

  const turns: string[] = [];
  let totalChars = 0;
  for (const row of rows) {
    let text = '';
    try {
      const parsed = JSON.parse(row.content_json) as { text?: unknown };
      if (typeof parsed.text === 'string') text = parsed.text.trim();
    } catch {
      text = row.content_json.trim();
    }
    if (!text) continue;
    const clipped = text.length > 2000 ? `${text.slice(0, 1999)}…` : text;
    const line = `${row.role === 'user' ? 'User' : 'Assistant'}: ${clipped}`;
    if (totalChars + line.length > MAX_HANDOFF_CHARS && turns.length > 0) break;
    turns.push(line);
    totalChars += line.length;
  }

  if (!turns.length) return '';
  turns.reverse();
  return [
    '[Previous conversation context from earlier in this session — continue seamlessly from here:]',
    ...turns,
    '[End of previous context. Current user message follows:]',
    '',
  ].join('\n');
}
