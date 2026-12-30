import crypto from 'node:crypto';
import { getDb } from '../db/index.js';
import type { AuthUser } from '../auth/session.js';
import { resolveExternalModelSelection } from '../external/store.js';
import { runApiWorker } from '../orchestration/api-workers.js';
import { generateLocalText } from '../local/inference.js';
import { resetCodexSessionThread } from '../codex/provider.js';
import { markSessionHandoff } from './session-handoff.js';

export interface ContextUsageInfo {
  usedTokens: number;
  contextWindowTokens: number;
  percent: number;
  activeMessageCount: number;
  hasCompactedSummary: boolean;
  compactedAt: number | null;
}

export interface CompactResult {
  compacted: boolean;
  reason?: string;
  summary?: string;
  compactedMessageCount: number;
  contextUsage: ContextUsageInfo;
}

interface SessionRow {
  id: string;
  user_id: string;
  project_id: string;
  mode: string;
  model_id: string | null;
  local_model_id: string | null;
  external_model_id: string | null;
  input_tokens: number;
  output_tokens: number;
  last_context_tokens: number;
  compacted_summary: string | null;
  compacted_at: number | null;
  root_path: string;
}

interface MessageRow {
  id: string;
  role: string;
  content_json: string;
  created_at: number;
}

export function inferContextWindow(mode: string, modelId?: string | null): number {
  const m = (modelId ?? '').toLowerCase();
  if (mode === 'local') return 32_768;
  if (m.includes('gemini')) return 1_000_000;
  if (m.includes('deepseek')) return 1_000_000;
  if (m.includes('claude')) return 200_000;
  if (m.includes('gpt-5') || m.includes('codex') || m.includes('o3') || m.includes('o4')) return 200_000;
  if (m.includes('gpt-4')) return 128_000;
  if (mode === 'antigravity') return 1_000_000;
  if (mode === 'codex') return 200_000;
  return 128_000;
}

function extractMessageText(contentJson: string): string {
  try {
    const parsed = JSON.parse(contentJson) as Record<string, unknown>;
    if (typeof parsed.text === 'string' && parsed.text.trim()) return parsed.text;
    if (typeof parsed.output === 'string' && parsed.output.trim()) return parsed.output;
    if (typeof parsed.title === 'string' && parsed.title.trim()) return parsed.title;
  } catch {
    // ignore malformed json
  }
  return contentJson;
}

export function computeContextUsage(sessionId: string): ContextUsageInfo {
  const db = getDb();
  const session = db
    .prepare(
      `SELECT mode, model_id, local_model_id, external_model_id,
              input_tokens, output_tokens, last_context_tokens, compacted_summary, compacted_at
       FROM agent_sessions WHERE id = ?`,
    )
    .get(sessionId) as Omit<SessionRow, 'id' | 'user_id' | 'project_id' | 'root_path'> | undefined;

  if (!session) {
    return {
      usedTokens: 0,
      contextWindowTokens: 128_000,
      percent: 0,
      activeMessageCount: 0,
      hasCompactedSummary: false,
      compactedAt: null,
    };
  }

  const since = session.compacted_at ?? 0;
  const rows = db
    .prepare(
      `SELECT content_json FROM agent_messages
       WHERE agent_session_id = ? AND role IN ('user', 'assistant') AND created_at > ?`,
    )
    .all(sessionId, since) as Array<{ content_json: string }>;

  let charCount = session.compacted_summary ? session.compacted_summary.length : 0;
  for (const row of rows) {
    charCount += extractMessageText(row.content_json).length;
  }

  const estimatedTokens = Math.ceil(charCount / 4);
  const usedTokens = session.last_context_tokens > 0
    ? Math.max(estimatedTokens, session.last_context_tokens)
    : estimatedTokens;

  const activeModelId =
    session.mode === 'external'
      ? session.external_model_id
      : session.mode === 'local'
        ? session.local_model_id
        : session.model_id;
  const contextWindowTokens = inferContextWindow(session.mode, activeModelId);
  const percent = Math.min(100, Math.round((usedTokens / Math.max(1, contextWindowTokens)) * 100));

  return {
    usedTokens,
    contextWindowTokens,
    percent,
    activeMessageCount: rows.length,
    hasCompactedSummary: Boolean(session.compacted_summary),
    compactedAt: session.compacted_at ?? null,
  };
}

export function buildStructuredCompaction(
  messages: Array<{ role: string; text: string }>,
  previousSummary?: string | null,
  customInstructions?: string,
): string {
  const userTurns = messages.filter((m) => m.role === 'user');
  const assistantTurns = messages.filter((m) => m.role === 'assistant');

  const pathMatches = new Set<string>();
  const pathRegex = /(?:[A-Za-z0-9_.-]+[\\/])+[A-Za-z0-9_.-]+\.[A-Za-z0-9]+/g;
  for (const m of messages) {
    for (const match of m.text.match(pathRegex) ?? []) {
      if (pathMatches.size < 20) pathMatches.add(match);
    }
  }

  const lines: string[] = ['## Compacted Session Context'];
  if (customInstructions?.trim()) {
    lines.push(`**Compaction Focus:** ${customInstructions.trim()}`);
  }
  if (previousSummary?.trim()) {
    lines.push('', '### Prior Context Summary', previousSummary.trim().slice(0, 1500));
  }
  if (userTurns.length > 0) {
    lines.push('', '### User Requests & Goals');
    for (const u of userTurns.slice(-5)) {
      const compact = u.text.replace(/\s+/g, ' ').trim().slice(0, 220);
      lines.push(`- ${compact}`);
    }
  }
  if (pathMatches.size > 0) {
    lines.push('', '### Files Referenced');
    lines.push([...pathMatches].map((p) => `- \`${p}\``).join('\n'));
  }
  if (assistantTurns.length > 0) {
    lines.push('', '### Latest Findings & Outcome');
    const lastAssistant = assistantTurns[assistantTurns.length - 1].text.trim().slice(0, 1200);
    lines.push(lastAssistant);
  }
  return lines.join('\n').trim();
}

async function tryLlmCompaction(
  session: SessionRow,
  user: AuthUser,
  transcript: string,
  previousSummary: string | null,
  instructions?: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const prompt = [
    'Summarize this coding agent conversation into a concise, high-signal handoff summary.',
    'Preserve: user goals, architectural decisions, exact file paths, symbol names, commands/test results, and remaining next steps.',
    instructions?.trim() ? `Special focus from user: ${instructions.trim()}` : '',
    previousSummary?.trim() ? `Previous compacted summary:\n${previousSummary.trim().slice(0, 2000)}` : '',
    'Conversation transcript:',
    transcript.slice(-24_000),
  ]
    .filter(Boolean)
    .join('\n\n');

  try {
    if (session.mode === 'external' && session.external_model_id && resolveExternalModelSelection(session.external_model_id)) {
      const out = await runApiWorker({
        model: {
          id: `external:${session.external_model_id}`,
          name: session.external_model_id,
          provider: 'external',
          modelId: session.external_model_id,
        },
        user,
        root: session.root_path,
        task: prompt,
        signal: signal ?? new AbortController().signal,
      });
      if (out.trim()) return out.trim();
    }
    if (session.mode === 'local' && session.local_model_id) {
      const out = await generateLocalText(session.local_model_id, prompt, { maxTokens: 900, signal });
      if (out.trim()) return out.trim();
    }
  } catch {
    // Fallback cleanly to deterministic structured compaction
  }
  return null;
}

export async function compactSession(params: {
  sessionId: string;
  user: AuthUser;
  instructions?: string;
  auto?: boolean;
  signal?: AbortSignal;
}): Promise<CompactResult> {
  const db = getDb();
  const session = db
    .prepare(
      `SELECT s.id, s.user_id, s.project_id, s.mode, s.model_id, s.local_model_id,
              s.external_model_id, s.input_tokens, s.output_tokens,
              s.compacted_summary, s.compacted_at, p.root_path
       FROM agent_sessions s
       JOIN projects p ON p.id = s.project_id
       WHERE s.id = ? AND s.user_id = ?`,
    )
    .get(params.sessionId, params.user.id) as SessionRow | undefined;

  if (!session) {
    throw new Error('Session not found.');
  }

  const since = session.compacted_at ?? 0;
  const rows = db
    .prepare(
      `SELECT id, role, content_json, created_at
       FROM agent_messages
       WHERE agent_session_id = ? AND role IN ('user', 'assistant') AND created_at > ?
       ORDER BY created_at ASC, rowid ASC`,
    )
    .all(session.id, since) as MessageRow[];

  if (rows.length === 0 && !session.compacted_summary) {
    return {
      compacted: false,
      reason: 'No messages to compact yet.',
      compactedMessageCount: 0,
      contextUsage: computeContextUsage(session.id),
    };
  }

  const normalized = rows.map((r) => ({
    role: r.role,
    text: extractMessageText(r.content_json),
  }));
  const transcript = normalized.map((m) => `[${m.role.toUpperCase()}]: ${m.text}`).join('\n\n');

  const llmSummary = await tryLlmCompaction(
    session,
    params.user,
    transcript,
    session.compacted_summary,
    params.instructions,
    params.signal,
  );
  const summary = llmSummary || buildStructuredCompaction(normalized, session.compacted_summary, params.instructions);

  const now = Date.now();
  db.prepare(
    `UPDATE agent_sessions
     SET compacted_summary = ?, compacted_at = ?, last_context_tokens = 0, updated_at = ?
     WHERE id = ?`,
  ).run(summary, now, now, session.id);

  const markerText = params.auto
    ? `Auto-compacted ${rows.length} message(s) into a fresh context summary.`
    : `Compacted ${rows.length} message(s) into a fresh context summary.`;
  db.prepare(
    `INSERT INTO agent_messages (id, agent_session_id, role, content_json, created_at)
     VALUES (?, ?, 'system', ?, ?)`,
  ).run(
    crypto.randomUUID(),
    session.id,
    JSON.stringify({
      text: markerText,
      kind: 'compaction',
      auto: Boolean(params.auto),
      summary,
      compactedMessageCount: rows.length,
    }),
    now,
  );

  if (session.mode === 'codex') {
    resetCodexSessionThread(session.id);
  } else {
    markSessionHandoff(session.id);
  }

  return {
    compacted: true,
    summary,
    compactedMessageCount: rows.length,
    contextUsage: computeContextUsage(session.id),
  };
}
