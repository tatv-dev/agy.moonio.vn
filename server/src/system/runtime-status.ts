import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { codexCommand, assertCodexProfileOwner, codexFileStoreArgs, codexLaunchEnv } from '../codex/rpc.js';
import { getAgyProfileEnv } from '../antigravity/agy-profiles.js';
import { config } from '../config.js';
import { applyRunAsEnv, wrapCliCommand } from './cli-identity.js';

type CliState = 'available' | 'unavailable' | 'unknown';
type AuthState = 'signed_in' | 'signed_out' | 'unknown';

type RuntimeStatus = { id: 'agy' | 'codex'; cli: CliState; auth: AuthState; detail: string };

function probe(bin: string, args: string[], options: { env?: NodeJS.ProcessEnv; cwd?: string; timeout?: number; maxBuffer?: number } = {}) {
  return new Promise<{ code: number | string | null; output: string }>((resolve) => {
    const child = execFile(bin, args, {
      timeout: 3000,
      maxBuffer: 8 * 1024,
      ...options,
      killSignal: 'SIGKILL',
      windowsHide: true,
    }, (error, stdout, stderr) => {
      // Only inspect output from ordinary exits. Never log or return raw CLI text.
      const code = error ? error.code ?? null : 0;
      const output = typeof code === 'number' ? stripVTControlCharacters(`${stdout}\n${stderr}`) : '';
      resolve({ code, output });
    });
    child.stdin?.on('error', () => { /* child may exit before stdin is closed */ });
    child.stdin?.end();
  });
}

function cliState(code: number | string | null): CliState {
  if (code === 0) return 'available';
  if (code === 'ENOENT' || code === 'EACCES' || code === 'EPERM') return 'unavailable';
  return 'unknown';
}

export async function checkAgyVersion() {
  const versionCmd = wrapCliCommand('agy', config.agyBin, ['--version']);
  const { code, output } = await probe(versionCmd.bin, versionCmd.args, { env: applyRunAsEnv(process.env, 'agy') });
  const cli = cliState(code);
  // Preserve the existing version display without returning arbitrary diagnostics.
  const version = cli === 'available'
    ? output.match(/^\s*(?:agy\s+|antigravity(?: cli)?\s+)?v?(\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9a-z.-]{1,24})?)\s*$/im)?.[1] ?? 'installed'
    : 'unavailable';
  return { cli, version, checkedAt: new Date().toISOString() };
}

const UNSUPPORTED_CMD_RE = /unexpected argument|unknown (?:command|subcommand|option|flag)|unrecognized (?:command|option|flag)/i;
const SIGNED_OUT_RE = /not (?:signed|logged) in|unauthenticated|authentication required|login required|please (?:log|sign) in|no credentials/i;

export async function checkAgyRuntime(cli: CliState, profileId?: string): Promise<RuntimeStatus> {
  if (cli !== 'available') {
    return {
      id: 'agy', cli, auth: 'unknown',
      detail: cli === 'unavailable' ? 'AGY CLI could not be launched by the service.'
        : 'AGY CLI did not complete its version check successfully.',
    };
  }

  const env = applyRunAsEnv(getAgyProfileEnv(profileId), 'agy');
  const statusCmd = wrapCliCommand('agy', config.agyBin, ['login', '--status']);
  const loginStatus = await probe(statusCmd.bin, statusCmd.args, { env });
  if (loginStatus.code === 0) {
    return { id: 'agy', cli, auth: 'signed_in', detail: 'AGY CLI reports an active sign-in.' };
  }
  if (loginStatus.code === 1 && !UNSUPPORTED_CMD_RE.test(loginStatus.output)) {
    return { id: 'agy', cli, auth: 'signed_out', detail: 'AGY CLI reports that it is signed out.' };
  }

  // Older AGY CLI builds (e.g. 1.5.26) do not expose `agy login --status`; fall back to `agy usage`.
  const usageCmd = wrapCliCommand('agy', config.agyBin, ['usage', '--output-format', 'text']);
  const usage = await probe(usageCmd.bin, usageCmd.args, { env, timeout: 10_000, maxBuffer: 32 * 1024 });
  if (usage.code === 0 && usage.output.trim().length > 0 && !SIGNED_OUT_RE.test(usage.output)) {
    return { id: 'agy', cli, auth: 'signed_in', detail: 'AGY CLI returned account usage for the signed-in profile.' };
  }
  if (typeof usage.code === 'number' && SIGNED_OUT_RE.test(usage.output)) {
    return { id: 'agy', cli, auth: 'signed_out', detail: 'AGY CLI reports that it is not signed in.' };
  }
  return { id: 'agy', cli, auth: 'unknown', detail: 'CLI responds, but AGY sign-in status could not be verified.' };
}

async function codexRuntime(): Promise<RuntimeStatus> {
  const result: RuntimeStatus = { id: 'codex', cli: 'unavailable', auth: 'unknown', detail: 'Codex is not configured on this server.' };
  if (!config.codex.bin || !config.codex.owner) return result;

  let profile: 'valid' | 'missing' | 'invalid' = 'invalid';
  try {
    if (fs.lstatSync(config.codex.home, { throwIfNoEntry: false })) {
      assertCodexProfileOwner();
      profile = 'valid';
    } else {
      profile = 'missing';
    }
  } catch { /* Do not probe auth against an invalid profile. */ }

  const options = { env: codexLaunchEnv(), ...(profile === 'valid' ? { cwd: config.codex.home } : {}) };
  const probeCodex = (args: string[]) => {
    const command = codexCommand(args);
    return probe(command.bin, command.args, options);
  };
  result.cli = cliState((await probeCodex(['--version'])).code);
  if (result.cli !== 'available') {
    result.detail = result.cli === 'unavailable' ? 'Codex CLI could not be launched by the service.'
      : 'Codex CLI did not complete its version check successfully.';
  } else if (profile !== 'valid') {
    result.detail = profile === 'missing' ? 'CLI responds; no Codex service profile exists yet.'
      : 'CLI responds; the Codex service profile could not be verified.';
  } else {
    // The app only supports ChatGPT sign-in. Do not claim readiness for API
    // keys, unrecognized CLI output, failures, or partial local credentials.
    const { code, output } = await probeCodex([...codexFileStoreArgs, 'login', 'status']);
    const lines = output.split(/\r?\n/).map(line => line.trim());
    if (code === 0 && lines.includes('Logged in using ChatGPT')) {
      result.auth = 'signed_in';
      result.detail = 'The Codex service profile reports a local ChatGPT sign-in. Backend access was not tested.';
    } else if (code === 1 && lines.includes('Not logged in')) {
      result.auth = 'signed_out';
      result.detail = 'The Codex service profile reports that it is signed out.';
    } else {
      result.detail = 'CLI responds, but a local ChatGPT sign-in could not be verified.';
    }
  }
  return result;
}

export async function checkCodexRuntime() {
  const runtime = await codexRuntime();
  return { runtime, checkedAt: new Date().toISOString() };
}
