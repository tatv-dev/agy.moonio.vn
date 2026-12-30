import { spawn } from 'node:child_process';
import { assertPathInAllowedRoots } from './fs-safe.js';
import { isRestScriptsWorkspace } from '../rest-client/ai-policy.js';
import { redactToolOutput } from '../security/toolcall-redaction.js';

export interface VerifyHookResult {
  ok: boolean;
  command: string;
  exitCode: number;
  output: string;
  durationMs: number;
}

const MAX_VERIFY_OUTPUT_BYTES = 32 * 1024;
const VERIFY_TIMEOUT_MS = 60_000;

export async function runProjectVerification(
  projectRoot: string,
  command: string,
  signal?: AbortSignal,
): Promise<VerifyHookResult> {
  const safeRoot = assertPathInAllowedRoots(projectRoot);
  if (isRestScriptsWorkspace(safeRoot)) {
    throw new Error('Verification hook is disabled for REST Scripts internal workspace.');
  }

  const trimmed = command.trim();
  if (!trimmed) {
    throw new Error('Verification command cannot be empty.');
  }
  if (trimmed.length > 500) {
    throw new Error('Verification command is too long (max 500 characters).');
  }

  const startedAt = Date.now();
  return new Promise<VerifyHookResult>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Verification cancelled.'));
      return;
    }

    const child = spawn(trimmed, {
      cwd: safeRoot,
      shell: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let truncated = false;
    let settled = false;

    const append = (chunk: Buffer) => {
      if (totalBytes >= MAX_VERIFY_OUTPUT_BYTES) {
        truncated = true;
        return;
      }
      const remaining = MAX_VERIFY_OUTPUT_BYTES - totalBytes;
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      chunks.push(slice);
      totalBytes += slice.length;
      if (chunk.length > remaining) truncated = true;
    };

    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      const raw = Buffer.concat(chunks).toString('utf8');
      resolve({
        ok: false,
        command: trimmed,
        exitCode: 124,
        output: redactToolOutput(`${raw}\n[Timed out after ${VERIFY_TIMEOUT_MS / 1000}s]`.trim()),
        durationMs: Date.now() - startedAt,
      });
    }, VERIFY_TIMEOUT_MS);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      reject(new Error('Verification cancelled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const raw = Buffer.concat(chunks).toString('utf8') + (truncated ? '\n...[output truncated]' : '');
      const exitCode = typeof code === 'number' ? code : 1;
      resolve({
        ok: exitCode === 0,
        command: trimmed,
        exitCode,
        output: redactToolOutput(raw.trim()),
        durationMs: Date.now() - startedAt,
      });
    });
  });
}
