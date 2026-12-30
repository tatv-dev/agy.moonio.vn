import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { getDb } from '../db/index.js';
import { isRestScriptsWorkspace } from '../rest-client/ai-policy.js';
import { resetCodexSessionThread } from '../codex/provider.js';
import { markSessionHandoff } from './session-handoff.js';

const MAX_UNTRACKED_FILE_BYTES = 512 * 1024;
const MAX_TOTAL_SNAPSHOT_BYTES = 2 * 1024 * 1024;

interface UntrackedSnapshot {
  path: string;
  contentBase64: string;
}

interface GitSnapshotData {
  headSha: string | null;
  trackedDiff: string;
  untrackedFiles: UntrackedSnapshot[];
}

export interface CheckpointSummary {
  id: string;
  turnIndex: number;
  messageId: string;
  userPromptPreview: string;
  gitHeadSha: string | null;
  hasCodeSnapshot: boolean;
  createdAt: number;
}

function runGit(cwd: string, args: string[], input?: string): string {
  return execFileSync('git', args, {
    cwd,
    input,
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 4 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function isGitRepo(cwd: string): boolean {
  try {
    return runGit(cwd, ['rev-parse', '--is-inside-work-tree']).trim() === 'true';
  } catch {
    return false;
  }
}

function captureGitSnapshot(projectRoot: string): GitSnapshotData | null {
  if (!isGitRepo(projectRoot)) return null;

  let headSha: string | null = null;
  try {
    headSha = runGit(projectRoot, ['rev-parse', 'HEAD']).trim() || null;
  } catch {
    headSha = null;
  }

  let trackedDiff = '';
  if (headSha) {
    try {
      trackedDiff = runGit(projectRoot, ['diff', 'HEAD', '--binary']);
    } catch {
      trackedDiff = '';
    }
  }

  const untrackedFiles: UntrackedSnapshot[] = [];
  let totalBytes = Buffer.byteLength(trackedDiff, 'utf8');
  try {
    const rawList = runGit(projectRoot, ['ls-files', '--others', '--exclude-standard', '-z']);
    const relPaths = rawList.split('\0').filter(Boolean);
    for (const rel of relPaths) {
      const fullPath = path.join(projectRoot, rel);
      try {
        const stat = fs.statSync(fullPath);
        if (!stat.isFile() || stat.size > MAX_UNTRACKED_FILE_BYTES) continue;
        if (totalBytes + stat.size > MAX_TOTAL_SNAPSHOT_BYTES) break;
        const buf = fs.readFileSync(fullPath);
        totalBytes += buf.length;
        untrackedFiles.push({
          path: rel,
          contentBase64: buf.toString('base64'),
        });
      } catch {
        // ignore unreadable untracked file
      }
    }
  } catch {
    // ignore
  }

  return { headSha, trackedDiff, untrackedFiles };
}

export function captureTurnCheckpoint(params: {
  sessionId: string;
  projectRoot?: string | null;
  messageId: string;
  userPrompt: string;
}): CheckpointSummary | null {
  const db = getDb();
  const prev = db
    .prepare('SELECT MAX(turn_index) AS maxTurn FROM session_checkpoints WHERE agent_session_id = ?')
    .get(params.sessionId) as { maxTurn: number | null } | undefined;
  const turnIndex = (prev?.maxTurn ?? 0) + 1;

  const canSnapshotGit = Boolean(params.projectRoot && !isRestScriptsWorkspace(params.projectRoot));
  const snapshot = canSnapshotGit && params.projectRoot ? captureGitSnapshot(params.projectRoot) : null;

  const id = crypto.randomUUID();
  const createdAt = Date.now();
  const preview = params.userPrompt.replace(/\s+/g, ' ').trim().slice(0, 160);

  db.prepare(
    `INSERT INTO session_checkpoints
      (id, agent_session_id, turn_index, message_id, user_prompt_preview, git_head_sha, git_status_json, snapshot_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    params.sessionId,
    turnIndex,
    params.messageId,
    preview,
    snapshot?.headSha ?? null,
    snapshot ? JSON.stringify(snapshot.untrackedFiles.map((f) => f.path)) : null,
    snapshot ? JSON.stringify(snapshot) : null,
    createdAt,
  );

  return {
    id,
    turnIndex,
    messageId: params.messageId,
    userPromptPreview: preview,
    gitHeadSha: snapshot?.headSha ?? null,
    hasCodeSnapshot: Boolean(snapshot),
    createdAt,
  };
}

export function listSessionCheckpoints(sessionId: string): CheckpointSummary[] {
  const rows = getDb()
    .prepare(
      `SELECT id, turn_index, message_id, user_prompt_preview, git_head_sha, snapshot_json, created_at
       FROM session_checkpoints
       WHERE agent_session_id = ?
       ORDER BY turn_index DESC, created_at DESC`,
    )
    .all(sessionId) as Array<{
    id: string;
    turn_index: number;
    message_id: string;
    user_prompt_preview: string;
    git_head_sha: string | null;
    snapshot_json: string | null;
    created_at: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    turnIndex: r.turn_index,
    messageId: r.message_id,
    userPromptPreview: r.user_prompt_preview,
    gitHeadSha: r.git_head_sha,
    hasCodeSnapshot: Boolean(r.snapshot_json),
    createdAt: r.created_at,
  }));
}

export function rewindSessionToCheckpoint(params: {
  sessionId: string;
  checkpointId: string;
  projectRoot?: string | null;
  restoreFiles: boolean;
}): {
  rewoundToTurn: number;
  deletedMessages: number;
  restoredFiles: boolean;
} {
  const db = getDb();
  const cp = db
    .prepare(
      `SELECT id, turn_index, message_id, git_head_sha, snapshot_json, created_at
       FROM session_checkpoints
       WHERE id = ? AND agent_session_id = ?`,
    )
    .get(params.checkpointId, params.sessionId) as
    | {
        id: string;
        turn_index: number;
        message_id: string;
        git_head_sha: string | null;
        snapshot_json: string | null;
        created_at: number;
      }
    | undefined;

  if (!cp) {
    throw new Error('Checkpoint not found.');
  }

  const msgRow = db
    .prepare('SELECT created_at FROM agent_messages WHERE id = ? AND agent_session_id = ?')
    .get(cp.message_id, params.sessionId) as { created_at: number } | undefined;
  const cutoffTs = msgRow?.created_at ?? cp.created_at;

  const delRes = db
    .prepare('DELETE FROM agent_messages WHERE agent_session_id = ? AND created_at >= ?')
    .run(params.sessionId, cutoffTs);

  db.prepare('DELETE FROM session_checkpoints WHERE agent_session_id = ? AND turn_index >= ?').run(
    params.sessionId,
    cp.turn_index,
  );

  // If compacted_at was after cutoff, reset compaction marker to avoid stale cutoff
  const sess = db
    .prepare('SELECT mode, compacted_at FROM agent_sessions WHERE id = ?')
    .get(params.sessionId) as { mode: string; compacted_at: number | null } | undefined;
  if (sess?.compacted_at && sess.compacted_at >= cutoffTs) {
    db.prepare('UPDATE agent_sessions SET compacted_summary = NULL, compacted_at = NULL, last_context_tokens = 0 WHERE id = ?').run(
      params.sessionId,
    );
  } else {
    db.prepare('UPDATE agent_sessions SET last_context_tokens = 0 WHERE id = ?').run(params.sessionId);
  }

  if (sess?.mode === 'codex') {
    resetCodexSessionThread(params.sessionId);
  } else {
    markSessionHandoff(params.sessionId);
  }

  let restoredFiles = false;
  if (
    params.restoreFiles &&
    cp.snapshot_json &&
    params.projectRoot &&
    !isRestScriptsWorkspace(params.projectRoot) &&
    isGitRepo(params.projectRoot)
  ) {
    const snapshot = JSON.parse(cp.snapshot_json) as GitSnapshotData;
    if (snapshot.headSha) {
      runGit(params.projectRoot, ['reset', '--hard', snapshot.headSha]);
      if (snapshot.trackedDiff.trim()) {
        runGit(params.projectRoot, ['apply', '--allow-empty', '-'], snapshot.trackedDiff);
      }
    }

    // Remove only untracked non-ignored files added after checkpoint (never touch .env or gitignored files)
    const keepUntracked = new Map(snapshot.untrackedFiles.map((f) => [f.path, f.contentBase64]));
    const currentUntracked = runGit(params.projectRoot, ['ls-files', '--others', '--exclude-standard', '-z'])
      .split('\0')
      .filter(Boolean);
    for (const rel of currentUntracked) {
      if (!keepUntracked.has(rel)) {
        const target = path.join(params.projectRoot, rel);
        try {
          fs.rmSync(target, { force: true });
        } catch {
          // ignore
        }
      }
    }
    for (const [rel, b64] of keepUntracked.entries()) {
      const target = path.join(params.projectRoot, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, Buffer.from(b64, 'base64'));
    }
    restoredFiles = true;
  }

  return {
    rewoundToTurn: cp.turn_index,
    deletedMessages: delRes.changes,
    restoredFiles,
  };
}
