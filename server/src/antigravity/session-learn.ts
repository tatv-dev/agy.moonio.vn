import fs from 'node:fs';
import path from 'node:path';
import type { AuthUser } from '../auth/session.js';
import { getDb } from '../db/index.js';
import { listExternalCatalogModels } from '../external/store.js';
import { runApiWorker } from '../orchestration/api-workers.js';
import { assertPathInAllowedRoots } from '../projects/fs-safe.js';
import { ALLOWED_INIT_TARGETS, type InitTargetFile } from '../projects/init-guide.js';
import { isRestScriptsWorkspace } from '../rest-client/ai-policy.js';
import { redactToolOutput } from '../security/toolcall-redaction.js';

interface LearnSessionRow {
  id: string;
  project_id: string;
  root_path: string;
  project_name: string;
}

function extractMessageText(contentJson: string): string {
  try {
    const parsed = JSON.parse(contentJson) as Record<string, unknown>;
    if (typeof parsed.text === 'string') return parsed.text;
  } catch {
    // ignore malformed json
  }
  return '';
}

function detectExistingGuides(safeRoot: string): InitTargetFile[] {
  return ALLOWED_INIT_TARGETS.filter((file) => {
    try {
      return fs.existsSync(path.join(safeRoot, file));
    } catch {
      return false;
    }
  });
}

function buildDeterministicLesson(
  messages: Array<{ role: string; text: string }>,
  focus?: string,
): string {
  const bullets: string[] = [];
  if (focus?.trim()) {
    bullets.push(`- Focus area: ${focus.trim()}`);
  }
  const assistantNotes = messages
    .filter((m) => m.role === 'assistant' && m.text.trim())
    .slice(-4);
  for (const note of assistantNotes) {
    const firstLine = note.text
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^[-*#>\s]+/, ''))
      .find((l) => l.length >= 16);
    if (firstLine) {
      bullets.push(`- ${firstLine.slice(0, 220)}`);
    }
  }
  if (bullets.length === 0) {
    bullets.push('- Record project-specific conventions, commands, and pitfalls discovered during work.');
  }
  return bullets.slice(0, 6).join('\n');
}

export async function extractSessionLesson(params: {
  sessionId: string;
  user: AuthUser;
  focus?: string;
  targetFile?: InitTargetFile;
  signal?: AbortSignal;
}): Promise<{
  targetFile: InitTargetFile;
  existingGuides: InitTargetFile[];
  suggestedLesson: string;
  modelUsed: string;
}> {
  const db = getDb();
  const session = db
    .prepare(
      `SELECT s.id, s.project_id, p.root_path, p.name AS project_name
       FROM agent_sessions s
       JOIN projects p ON p.id = s.project_id
       WHERE s.id = ? AND s.user_id = ?`,
    )
    .get(params.sessionId, params.user.id) as LearnSessionRow | undefined;

  if (!session) {
    throw new Error('Session not found.');
  }

  const safeRoot = assertPathInAllowedRoots(session.root_path);
  if (isRestScriptsWorkspace(safeRoot)) {
    throw new Error('/learn is disabled for REST Scripts internal workspace.');
  }

  const existingGuides = detectExistingGuides(safeRoot);
  const targetFile: InitTargetFile = params.targetFile ?? existingGuides[0] ?? 'AGENTS.md';

  const rows = db
    .prepare(
      `SELECT role, content_json
       FROM agent_messages
       WHERE agent_session_id = ? AND role IN ('user', 'assistant')
       ORDER BY created_at DESC, rowid DESC
       LIMIT 24`,
    )
    .all(params.sessionId) as Array<{ role: string; content_json: string }>;

  const messages = rows
    .reverse()
    .map((r) => ({ role: r.role, text: extractMessageText(r.content_json).trim() }))
    .filter((m) => m.text.length > 0);

  let transcript = '';
  for (const m of messages) {
    const chunk = `[${m.role.toUpperCase()}]: ${redactToolOutput(m.text.slice(0, 1500))}\n\n`;
    if (transcript.length + chunk.length > 12_000) break;
    transcript += chunk;
  }

  const focusLine = params.focus?.trim() ? `\nUser focus: ${params.focus.trim()}\n` : '';
  const extModels = listExternalCatalogModels();
  let suggestedLesson = '';
  let modelUsed = 'deterministic';

  if (extModels.length > 0 && transcript.trim().length > 0) {
    const selected = extModels[0];
    const prompt = [
      `You are extracting reusable engineering lessons and project conventions for "${session.project_name}" (${targetFile}).`,
      'Review the conversation transcript below and produce 2 to 6 concise Markdown bullet points (`- ...`) capturing:',
      '- Project-specific architecture rules, build/test commands, or naming conventions',
      '- Pitfalls, edge cases, or bug root-causes to avoid in future sessions',
      'Do NOT include secrets, tokens, one-off task chatter, or generic advice. Output ONLY the Markdown bullet list.',
      focusLine,
      '--- TRANSCRIPT ---',
      transcript.trim(),
    ].join('\n');

    try {
      const output = await runApiWorker({
        user: params.user,
        root: '/private-learn-extract',
        model: {
          id: `external:${selected.id}`,
          name: selected.name,
          provider: 'external',
          modelId: selected.id,
        },
        task: prompt,
        signal: params.signal ?? AbortSignal.timeout(30_000),
      });
      if (output.trim()) {
        suggestedLesson = redactToolOutput(output).trim();
        modelUsed = selected.name;
      }
    } catch {
      // Fall back to deterministic summary when external model is unavailable or fails
    }
  }

  if (!suggestedLesson) {
    suggestedLesson = redactToolOutput(buildDeterministicLesson(messages, params.focus)).trim();
  }

  return {
    targetFile,
    existingGuides,
    suggestedLesson,
    modelUsed,
  };
}

export function saveSessionLesson(params: {
  projectRoot: string;
  targetFile: InitTargetFile;
  content: string;
}): { targetFile: InitTargetFile; bytes: number; appended: boolean } {
  if (!ALLOWED_INIT_TARGETS.includes(params.targetFile)) {
    throw new Error('Invalid target guide file.');
  }
  const safeRoot = assertPathInAllowedRoots(params.projectRoot);
  if (isRestScriptsWorkspace(safeRoot)) {
    throw new Error('/learn is disabled for REST Scripts internal workspace.');
  }
  const trimmed = redactToolOutput(params.content).trim();
  if (!trimmed) {
    throw new Error('Lesson content cannot be empty.');
  }

  const targetPath = path.join(safeRoot, params.targetFile);
  const resolved = path.resolve(targetPath);
  if (path.dirname(resolved) !== path.resolve(safeRoot)) {
    throw new Error('Invalid target path.');
  }

  const existed = fs.existsSync(resolved);
  let nextContent: string;
  if (existed) {
    const existing = fs.readFileSync(resolved, 'utf8').replace(/\r\n/g, '\n').trimEnd();
    const hasHeading = /^##\s+Learned Conventions\b/m.test(existing);
    nextContent = hasHeading
      ? `${existing}\n${trimmed}\n`
      : `${existing}\n\n## Learned Conventions\n\n${trimmed}\n`;
  } else {
    nextContent = `# Project Agent Guide\n\n## Learned Conventions\n\n${trimmed}\n`;
  }

  fs.writeFileSync(resolved, nextContent, 'utf8');
  return {
    targetFile: params.targetFile,
    bytes: Buffer.byteLength(nextContent, 'utf8'),
    appended: existed,
  };
}
