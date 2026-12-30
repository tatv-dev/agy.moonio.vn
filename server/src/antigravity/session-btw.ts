import { getDb } from '../db/index.js';
import type { AuthUser } from '../auth/session.js';
import { listExternalCatalogModels, resolveExternalModelSelection } from '../external/store.js';
import { runApiWorker } from '../orchestration/api-workers.js';
import { generateLocalText } from '../local/inference.js';

interface BtwSessionRow {
  id: string;
  mode: string;
  local_model_id: string | null;
  external_model_id: string | null;
  compacted_summary: string | null;
  compacted_at: number | null;
  root_path: string;
}

function extractText(contentJson: string): string {
  try {
    const parsed = JSON.parse(contentJson) as Record<string, unknown>;
    if (typeof parsed.text === 'string') return parsed.text;
  } catch {
    // ignore
  }
  return contentJson;
}

export async function askSideQuestion(params: {
  sessionId: string;
  user: AuthUser;
  question: string;
  signal?: AbortSignal;
}): Promise<{ answer: string; modelUsed: string }> {
  const question = params.question.trim();
  if (!question) {
    throw new Error('Enter a side question after /btw.');
  }

  const db = getDb();
  const session = db
    .prepare(
      `SELECT s.id, s.mode, s.local_model_id, s.external_model_id,
              s.compacted_summary, s.compacted_at, p.root_path
       FROM agent_sessions s
       JOIN projects p ON p.id = s.project_id
       WHERE s.id = ? AND s.user_id = ?`,
    )
    .get(params.sessionId, params.user.id) as BtwSessionRow | undefined;

  if (!session) {
    throw new Error('Session not found.');
  }

  const since = session.compacted_at ?? 0;
  const rows = db
    .prepare(
      `SELECT role, content_json
       FROM agent_messages
       WHERE agent_session_id = ? AND role IN ('user', 'assistant') AND created_at > ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 10`,
    )
    .all(session.id, since) as Array<{ role: string; content_json: string }>;

  const historyText = rows
    .reverse()
    .map((r) => `[${r.role.toUpperCase()}]: ${extractText(r.content_json).slice(0, 1200)}`)
    .join('\n\n');

  const prompt = [
    'You are answering an ephemeral side question (/btw) from the user.',
    'Do NOT modify any files or run destructive commands. Answer concisely and directly.',
    session.compacted_summary ? `Compacted context:\n${session.compacted_summary.slice(0, 2000)}` : '',
    historyText ? `Recent conversation:\n${historyText}` : '',
    `Side question: ${question}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  if (session.mode === 'local' && session.local_model_id) {
    const answer = await generateLocalText(session.local_model_id, prompt, {
      maxTokens: 700,
      signal: params.signal,
    });
    return { answer: answer.trim() || '(No response)', modelUsed: `local:${session.local_model_id}` };
  }

  const preferredExternal =
    session.mode === 'external' && session.external_model_id && resolveExternalModelSelection(session.external_model_id)
      ? session.external_model_id
      : listExternalCatalogModels()[0]?.id;

  if (preferredExternal) {
    const answer = await runApiWorker({
      model: {
        id: `external:${preferredExternal}`,
        name: preferredExternal,
        provider: 'external',
        modelId: preferredExternal,
      },
      user: params.user,
      root: session.root_path,
      task: prompt,
      signal: params.signal ?? new AbortController().signal,
    });
    return { answer: answer.trim() || '(No response)', modelUsed: preferredExternal };
  }

  throw new Error('Configure at least one External or Local model in Settings to answer /btw side questions.');
}
