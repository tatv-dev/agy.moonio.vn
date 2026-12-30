import { execFile, spawn } from 'node:child_process';
import { promisify, stripVTControlCharacters } from 'node:util';
import { config } from '../config.js';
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

let cachedModels: { at: number; items: WorkerModel[] } | null = null;

function buildSanitizedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of STRIPPED_ENV_KEYS) {
    delete env[key];
  }
  return env;
}

export function parseOpenCodeModelsOutput(raw: string): WorkerModel[] {
  const cleaned = stripVTControlCharacters(raw);
  const seen = new Set<string>();
  const models: WorkerModel[] = [];

  for (const line of cleaned.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^(?:#|warning|error|info|available|fetching|loading|usage|models?:)/i.test(trimmed)) continue;
    // Accept typical OpenCode model IDs like `opencode/deepseek-v4.1-flash-free` or `deepseek-v4.1-flash-free`.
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
      description: `OpenCode CLI (${token})`,
    });
  }

  // Surface free promotional models at the top for convenience.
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

export function parseOpenCodeRunOutput(raw: string): string {
  const cleaned = stripVTControlCharacters(raw).trim();
  if (!cleaned) return '';

  const textParts: string[] = [];
  let sawJson = false;

  for (const line of cleaned.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const evt = JSON.parse(trimmed) as Record<string, unknown>;
      sawJson = true;
      const part = evt.part && typeof evt.part === 'object' ? (evt.part as Record<string, unknown>) : undefined;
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
    } catch {
      // Ignore malformed JSON line
    }
  }

  if (textParts.length > 0) return textParts.join('\n').trim();
  return sawJson ? '' : cleaned;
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

export async function runOpenCode({ model, root, task, signal, onProgress }: WorkerContext): Promise<string> {
  signal.throwIfAborted();
  const args = ['run', '--standalone', '--model', model.modelId, '--format', 'json', task];

  return new Promise<string>((resolve, reject) => {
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

    const finish = (err?: Error, output?: string) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(output ?? '');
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
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      const parsed = parseOpenCodeRunOutput(stdout);
      if (code !== 0 && !parsed) {
        const safeErr = redactToolOutput(stripVTControlCharacters(stderr).trim()).slice(0, 300);
        finish(new Error(safeErr || `OpenCode CLI exited with code ${String(code ?? 'unknown')}.`));
        return;
      }
      const safeOut = redactToolOutput(parsed).trim().slice(0, MAX_OUTPUT_CHARS).replace(/[\uD800-\uDBFF]$/, '');
      if (!safeOut) {
        finish(new Error('OpenCode worker returned no text.'));
        return;
      }
      finish(undefined, safeOut);
    });
  });
}
