import { execFile, spawn } from 'node:child_process';
import { promisify, stripVTControlCharacters } from 'node:util';
import { config } from '../config.js';
import { getDb, recordSessionUsage } from '../db/index.js';
import { redactToolOutput } from '../security/toolcall-redaction.js';
import type { WorkerContext, WorkerModel } from './types.js';

const execFileAsync = promisify(execFile);

const MODELS_CACHE_TTL_MS = 60_000;
const MAX_OUTPUT_CHARS = 8192;
const MAX_STDOUT_BYTES = 512 * 1024;
const STRIPPED_ENV_KEYS = [
  'DB_ENCRYPTION_KEY',
  'APP_MASTER_KEY',
  'GITHUB_APP_CLIENT_SECRET',
  'GITHUB_APP_CLIENT_ID',
  'COOKIE_SECRET',
];

export interface OpenCodeTokenStats {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface OpenCodeRunResult {
  text: string;
  sessionId: string | null;
  tokens: OpenCodeTokenStats | null;
}

let cachedModels: { at: number; items: WorkerModel[] } | null = null;

function buildSanitizedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of STRIPPED_ENV_KEYS) {
    delete env[key];
  }
  return env;
}

export function getMappedOpenCodeSession(agentSessionId: string, modelId: string): string | null {
  try {
    const row = getDb()
      .prepare('SELECT opencode_session_id FROM opencode_sessions WHERE agent_session_id = ? AND worker_key = ?')
      .get(agentSessionId, modelId) as { opencode_session_id?: string } | undefined;
    return row?.opencode_session_id?.trim() || null;
  } catch {
    return null;
  }
}

export function saveMappedOpenCodeSession(
  agentSessionId: string,
  modelId: string,
  opencodeSessionId: string,
  tokens: OpenCodeTokenStats | null,
): void {
  try {
    const now = Date.now();
    getDb()
      .prepare(`
        INSERT INTO opencode_sessions
          (agent_session_id, worker_key, opencode_session_id, model_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(agent_session_id, worker_key) DO UPDATE SET
          opencode_session_id = excluded.opencode_session_id,
          model_id = excluded.model_id,
          input_tokens = input_tokens + excluded.input_tokens,
          output_tokens = output_tokens + excluded.output_tokens,
          cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
          cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
          updated_at = excluded.updated_at
      `)
      .run(
        agentSessionId,
        modelId,
        opencodeSessionId,
        modelId,
        tokens?.input ?? 0,
        tokens?.output ?? 0,
        tokens?.cacheRead ?? 0,
        tokens?.cacheWrite ?? 0,
        now,
      );
    if (tokens && (tokens.input > 0 || tokens.output > 0)) {
      recordSessionUsage(agentSessionId, {
        addInputTokens: tokens.input,
        addOutputTokens: tokens.output,
      });
    }
  } catch {
    // Do not fail worker reply if usage/mapping write fails
  }
}

export function parseOpenCodeModelsOutput(raw: string): WorkerModel[] {
  const cleaned = stripVTControlCharacters(raw);
  const seen = new Set<string>();
  const models: WorkerModel[] = [];

  for (const line of cleaned.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^(?:#|warning|error|info|available|fetching|loading|usage|models?:)/i.test(trimmed)) continue;
    const token = trimmed.split(/\s+/)[0];
    if (!token || token.length > 160 || !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._:@-]+)*$/.test(token)) continue;
    if (seen.has(token)) continue;
    seen.add(token);

    const displayName = token.includes('/') ? token.split('/').slice(1).join('/') : token;
    const isFree = /(?:^|[-/:])free(?:$|[-/:])/i.test(token);
    models.push({
      id: `opencode:${token}`,
      name: isFree ? `${displayName} (free)` : displayName,
      provider: 'opencode',
      modelId: token,
      description: `OpenCode CLI (${token}) · native session caching`,
    });
  }

  models.sort((a, b) => {
    const af = a.name.endsWith('(free)') ? 0 : 1;
    const bf = b.name.endsWith('(free)') ? 0 : 1;
    if (af !== bf) return af - bf;
    return a.name.localeCompare(b.name);
  });

  return models.slice(0, 80);
}

export function invalidateOpenCodeModelsCache(): void {
  cachedModels = null;
}

export async function listOpenCodeModels(force = false): Promise<WorkerModel[]> {
  if (!force && cachedModels && Date.now() - cachedModels.at < MODELS_CACHE_TTL_MS) {
    return cachedModels.items;
  }
  try {
    const { stdout } = await execFileAsync(config.opencodeBin, ['models'], {
      env: buildSanitizedEnv(),
      timeout: 10_000,
      maxBuffer: 256 * 1024,
      windowsHide: true,
    });
    const items = parseOpenCodeModelsOutput(stdout);
    cachedModels = { at: Date.now(), items };
    return items;
  } catch {
    return cachedModels?.items ?? [];
  }
}

export function parseOpenCodeRunResult(raw: string): OpenCodeRunResult {
  const cleaned = stripVTControlCharacters(raw).trim();
  if (!cleaned) return { text: '', sessionId: null, tokens: null };

  const textParts: string[] = [];
  let sawJson = false;
  let sessionId: string | null = null;
  let totals: OpenCodeTokenStats | null = null;

  for (const line of cleaned.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const evt = JSON.parse(trimmed) as Record<string, unknown>;
      sawJson = true;
      if (!sessionId && typeof evt.sessionID === 'string' && evt.sessionID.trim()) {
        sessionId = evt.sessionID.trim();
      }
      const part = evt.part && typeof evt.part === 'object' ? (evt.part as Record<string, unknown>) : undefined;
      if (!sessionId && typeof part?.sessionID === 'string' && part.sessionID.trim()) {
        sessionId = part.sessionID.trim();
      }
      if (evt.type === 'text' && typeof part?.text === 'string' && part.text.trim()) {
        textParts.push(part.text);
      } else if (evt.type === 'text' && typeof evt.text === 'string' && evt.text.trim()) {
        textParts.push(evt.text);
      } else if (typeof evt.content === 'string' && evt.content.trim()) {
        textParts.push(evt.content);
      } else if (evt.message && typeof evt.message === 'object') {
        const msg = evt.message as Record<string, unknown>;
        if (typeof msg.content === 'string' && msg.content.trim()) {
          textParts.push(msg.content);
        }
      }
      if (evt.type === 'step_finish' && part?.tokens && typeof part.tokens === 'object') {
        const t = part.tokens as Record<string, unknown>;
        const cache = t.cache && typeof t.cache === 'object' ? (t.cache as Record<string, unknown>) : undefined;
        if (!totals) {
          totals = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
        }
        totals.input += Number(t.input) || 0;
        totals.output += Number(t.output) || 0;
        totals.reasoning += Number(t.reasoning) || 0;
        totals.cacheRead += Number(cache?.read) || 0;
        totals.cacheWrite += Number(cache?.write) || 0;
      }
    } catch {
      // Ignore malformed JSON line
    }
  }

  return {
    text: textParts.length > 0 ? textParts.join('\n').trim() : (sawJson ? '' : cleaned),
    sessionId,
    tokens: totals,
  };
}

export function parseOpenCodeRunOutput(raw: string): string {
  return parseOpenCodeRunResult(raw).text;
}

function extractProgressLabel(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const evt = JSON.parse(trimmed) as Record<string, unknown>;
    const part = evt.part && typeof evt.part === 'object' ? (evt.part as Record<string, unknown>) : undefined;
    if ((evt.type === 'tool_use' || evt.type === 'tool') && typeof (part?.tool ?? evt.tool) === 'string') {
      const toolName = String(part?.tool ?? evt.tool);
      const state = part?.state && typeof part.state === 'object' ? (part.state as Record<string, unknown>) : undefined;
      const input = (state?.input ?? part?.input ?? evt.input) as Record<string, unknown> | undefined;
      const target =
        (typeof input?.path === 'string' && input.path) ||
        (typeof input?.filePath === 'string' && input.filePath) ||
        (typeof input?.command === 'string' && input.command) ||
        '';
      return redactToolOutput(target ? `${toolName}(${target})` : toolName).replace(/\s+/g, ' ').trim().slice(0, 120);
    }
  } catch {
    // ignore
  }
  return null;
}

function spawnOpenCodeOnce(
  modelId: string,
  root: string,
  task: string,
  signal: AbortSignal,
  existingSessionId: string | null,
  onProgress?: (step: string) => void,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const args = ['run', '--standalone', '--model', modelId, '--format', 'json'];
  if (existingSessionId) {
    args.push('--session', existingSessionId);
  }
  args.push(task);

  return new Promise((resolve, reject) => {
    const child = spawn(config.opencodeBin, args, {
      cwd: root,
      env: buildSanitizedEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let lineBuffer = '';
    let settled = false;

    const finish = (err?: Error, res?: { code: number | null; stdout: string; stderr: string }) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(res!);
    };

    const onAbort = () => {
      child.kill('SIGTERM');
      finish(new Error('OpenCode worker cancelled.'));
    };
    signal.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes < MAX_STDOUT_BYTES) {
        const take = chunk.subarray(0, MAX_STDOUT_BYTES - stdoutBytes);
        stdoutChunks.push(take);
        stdoutBytes += take.length;
      }
      if (onProgress) {
        lineBuffer += chunk.toString('utf8');
        const lines = lineBuffer.split(/\r?\n/);
        lineBuffer = lines.pop() ?? '';
        for (const l of lines) {
          const step = extractProgressLabel(l);
          if (step) onProgress(step);
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes < 32 * 1024) {
        const take = chunk.subarray(0, 32 * 1024 - stderrBytes);
        stderrChunks.push(take);
        stderrBytes += take.length;
      }
    });

    child.on('error', () => {
      signal.throwIfAborted();
      finish(new Error('OpenCode CLI failed to launch.'));
    });

    child.on('close', (code) => {
      if (signal.aborted) {
        finish(new Error('OpenCode worker cancelled.'));
        return;
      }
      finish(undefined, {
        code: typeof code === 'number' ? code : null,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
    });
  });
}

export async function runOpenCode({ model, root, task, signal, sessionId, onProgress }: WorkerContext): Promise<string> {
  signal.throwIfAborted();
  const mappedSessionId = sessionId ? getMappedOpenCodeSession(sessionId, model.modelId) : null;

  let run = await spawnOpenCodeOnce(model.modelId, root, task, signal, mappedSessionId, onProgress);
  let parsed = parseOpenCodeRunResult(run.stdout);

  // If a previously mapped native session expired or cannot be resumed, retry once fresh.
  if (mappedSessionId && run.code !== 0 && !parsed.text) {
    signal.throwIfAborted();
    run = await spawnOpenCodeOnce(model.modelId, root, task, signal, null, onProgress);
    parsed = parseOpenCodeRunResult(run.stdout);
  }

  if (run.code !== 0 && !parsed.text) {
    const safeErr = redactToolOutput(stripVTControlCharacters(run.stderr).trim()).slice(0, 300);
    throw new Error(safeErr || `OpenCode CLI exited with code ${String(run.code ?? 'unknown')}.`);
  }

  if (sessionId && parsed.sessionId) {
    saveMappedOpenCodeSession(sessionId, model.modelId, parsed.sessionId, parsed.tokens);
  }

  const safeOut = redactToolOutput(parsed.text).trim().slice(0, MAX_OUTPUT_CHARS).replace(/[\uD800-\uDBFF]$/, '');
  if (!safeOut) {
    throw new Error('OpenCode worker returned no text.');
  }
  return safeOut;
}
