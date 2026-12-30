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
  const session = db
    .prepare('SELECT compacted_summary, compacted_at FROM agent_sessions WHERE id = ?')
    .get(sessionId) as { compacted_summary: string | null; compacted_at: number | null } | undefined;
  const since = session?.compacted_at ?? 0;

  const rows = db
    .prepare(
      `SELECT role, content_json
       FROM agent_messages
       WHERE agent_session_id = ? AND role IN ('user', 'assistant') AND created_at > ?
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(sessionId, since, MAX_HANDOFF_MESSAGES) as Array<{ role: string; content_json: string }>;

  const turns: string[] = [];
  let totalChars = 0;
  if (session?.compacted_summary?.trim()) {
    const summaryBlock = `[Compacted Session Context]\n${session.compacted_summary.trim()}`;
    turns.push(summaryBlock);
    totalChars += summaryBlock.length;
  }

  const recentTurns: string[] = [];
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
    if (totalChars + line.length > MAX_HANDOFF_CHARS && (recentTurns.length > 0 || turns.length > 0)) break;
    recentTurns.push(line);
    totalChars += line.length;
  }

  recentTurns.reverse();
  const allTurns = [...turns, ...recentTurns];
  if (!allTurns.length) return '';
  return [
    '[Previous conversation context from earlier in this session — continue seamlessly from here:]',
    ...allTurns,
    '[End of previous context. Current user message follows:]',
    '',
  ].join('\n');
}
