import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { codexCommand, assertCodexProfileOwner, codexFileStoreArgs, codexLaunchEnv } from '../codex/rpc.js';
import { getAgyProfileEnv } from '../antigravity/agy-profiles.js';
import { config } from '../config.js';
import { applyRunAsEnv, wrapCliCommand } from './cli-identity.js';

type CliState = 'available' | 'unavailable' | 'unknown';
type AuthState = 'signed_in' | 'signed_out' | 'unknown';

type RuntimeId = 'agy' | 'codex' | 'opencode';
type RuntimeStatus = { id: RuntimeId; cli: CliState; auth: AuthState; detail: string; version?: string };

export type CliUpdateInfo = {
  id: RuntimeId;
  currentVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  error?: string;
};

export type CliUpdateResult = {
  id: RuntimeId;
  ok: boolean;
  previousVersion: string | null;
  version: string | null;
  detail: string;
};

function parseSemver(text: string): string | null {
  const match = text.match(/v?(\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9a-z.-]{1,24})?)/i);
  return match ? match[1] : null;
}

function compareSemver(a: string, b: string): number {
  const split = (v: string) => {
    const [core, pre] = v.split('-', 2);
    return { nums: core.split('.').map(n => Number(n) || 0), pre: pre ?? '' };
  };
  const pa = split(a);
  const pb = split(b);
  for (let i = 0; i < Math.max(pa.nums.length, pb.nums.length); i++) {
    const diff = (pa.nums[i] ?? 0) - (pb.nums[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  return pa.pre.localeCompare(pb.pre);
}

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

export async function checkAgyRuntime(cli: CliState, profileId?: string, version?: string): Promise<RuntimeStatus> {
  if (cli !== 'available') {
    return {
      id: 'agy', cli, auth: 'unknown', version,
      detail: cli === 'unavailable' ? 'AGY CLI could not be launched by the service.'
        : 'AGY CLI did not complete its version check successfully.',
    };
  }

  const env = applyRunAsEnv(getAgyProfileEnv(profileId), 'agy');
  const statusCmd = wrapCliCommand('agy', config.agyBin, ['login', '--status']);
  const loginStatus = await probe(statusCmd.bin, statusCmd.args, { env });
  if (loginStatus.code === 0) {
    return { id: 'agy', cli, auth: 'signed_in', version, detail: 'AGY CLI reports an active sign-in.' };
  }
  if (loginStatus.code === 1 && !UNSUPPORTED_CMD_RE.test(loginStatus.output)) {
    return { id: 'agy', cli, auth: 'signed_out', version, detail: 'AGY CLI reports that it is signed out.' };
  }

  // Older AGY CLI builds (e.g. 1.5.26) do not expose `agy login --status`; fall back to `agy usage`.
  const usageCmd = wrapCliCommand('agy', config.agyBin, ['usage', '--output-format', 'text']);
  const usage = await probe(usageCmd.bin, usageCmd.args, { env, timeout: 10_000, maxBuffer: 32 * 1024 });
  if (usage.code === 0 && usage.output.trim().length > 0 && !SIGNED_OUT_RE.test(usage.output)) {
    return { id: 'agy', cli, auth: 'signed_in', version, detail: 'AGY CLI returned account usage for the signed-in profile.' };
  }
  if (typeof usage.code === 'number' && SIGNED_OUT_RE.test(usage.output)) {
    return { id: 'agy', cli, auth: 'signed_out', version, detail: 'AGY CLI reports that it is not signed in.' };
  }
  return { id: 'agy', cli, auth: 'unknown', version, detail: 'CLI responds, but AGY sign-in status could not be verified.' };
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
  const versionProbe = await probeCodex(['--version']);
  result.cli = cliState(versionProbe.code);
  result.version = result.cli === 'available' ? (parseSemver(versionProbe.output) ?? 'installed') : 'unavailable';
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

function extractAgyCliReleaseVersion(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const data = payload as Record<string, unknown>;
  const direct = [
    (data.cli as Record<string, unknown> | undefined)?.version,
    ((data.products as Record<string, unknown> | undefined)?.cli as Record<string, unknown> | undefined)?.version,
    (data.antigravityCli as Record<string, unknown> | undefined)?.version,
  ];
  for (const cand of direct) {
    if (typeof cand === 'string') {
      const parsed = parseSemver(cand);
      if (parsed) return parsed;
    }
  }
  const arrays = [data.releases, data.products, data.items];
  for (const arr of arrays) {
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const label = `${rec.id ?? ''} ${rec.name ?? ''} ${rec.product ?? ''}`.toLowerCase();
      if (label.includes('cli') && typeof rec.version === 'string') {
        const parsed = parseSemver(rec.version);
        if (parsed) return parsed;
      }
    }
  }
  return null;
}

export async function checkOpenCodeRuntime(): Promise<RuntimeStatus> {
  const verProbe = await probe(config.opencodeBin, ['--version'], { timeout: 3000 });
  const cli = cliState(verProbe.code);
  if (cli !== 'available') {
    return {
      id: 'opencode',
      cli,
      auth: 'unknown',
      detail: cli === 'unavailable'
        ? 'OpenCode CLI is not installed or not found in PATH (OPENCODE_BIN).'
        : 'OpenCode CLI did not complete its version check successfully.',
    };
  }
  const version = parseSemver(verProbe.output) ?? 'installed';
  const hasApiKey = Boolean(process.env.OPENCODE_API_KEY?.trim());
  const modelsProbe = await probe(config.opencodeBin, ['models'], { timeout: 8000, maxBuffer: 256 * 1024 });
  if (modelsProbe.code === 0) {
    const modelLines = modelsProbe.output
      .split(/\r?\n/)
      .map((l) => l.trim().split(/\s+/)[0])
      .filter((tok) => tok && /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._:@-]+)+$/.test(tok));
    const uniqueModels = [...new Set(modelLines)];
    if (uniqueModels.length > 0) {
      const freeCount = uniqueModels.filter((m) => /(?:^|[-/:])free(?:$|[-/:])/i.test(m)).length;
      return {
        id: 'opencode',
        cli,
        auth: 'signed_in',
        version,
        detail: `Ready with ${uniqueModels.length} model(s)${freeCount > 0 ? ` (${freeCount} free)` : ''}${hasApiKey ? ' · OPENCODE_API_KEY set' : ' · no login required'}.`,
      };
    }
  }
  if (hasApiKey) {
    return {
      id: 'opencode',
      cli,
      auth: 'signed_in',
      version,
      detail: 'OpenCode CLI is runnable and OPENCODE_API_KEY is configured.',
    };
  }
  const authProbe = await probe(config.opencodeBin, ['auth', 'list'], { timeout: 4000, maxBuffer: 16 * 1024 });
  if (authProbe.code === 0) {
    const out = authProbe.output.trim();
    if (!out || /no (?:credentials|providers|auth|authenticated)|0 credentials/i.test(out)) {
      return {
        id: 'opencode',
        cli,
        auth: 'signed_out',
        version,
        detail: 'OpenCode CLI is installed, but no models or credentials were detected.',
      };
    }
    return {
      id: 'opencode',
      cli,
      auth: 'signed_in',
      version,
      detail: 'OpenCode CLI is runnable and reports configured provider credentials.',
    };
  }
  return {
    id: 'opencode',
    cli,
    auth: 'unknown',
    version,
    detail: 'OpenCode CLI responds, but available models could not be verified automatically.',
  };
}

export async function checkCliUpdate(id: RuntimeId, currentVersion?: string): Promise<CliUpdateInfo> {
  const cur = currentVersion ? parseSemver(currentVersion) : null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    if (id === 'agy') {
      const res = await fetch('https://antigravity.google/api/releases.json', {
        signal: controller.signal,
        headers: { accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const latest = extractAgyCliReleaseVersion(json);
      if (!latest) return { id, currentVersion: cur, latestVersion: null, updateAvailable: false, error: 'Could not parse latest AGY CLI version.' };
      return {
        id,
        currentVersion: cur,
        latestVersion: latest,
        updateAvailable: Boolean(cur && compareSemver(cur, latest) < 0),
      };
    }

    const pkg = id === 'opencode' ? '@opencode/cli' : '@openai/codex';
    const label = id === 'opencode' ? 'OpenCode' : 'Codex';
    const res = await fetch(`https://registry.npmjs.org/${pkg}/latest`, {
      signal: controller.signal,
      headers: { accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json()) as { version?: unknown };
    const latest = typeof json.version === 'string' ? parseSemver(json.version) : null;
    if (!latest) return { id, currentVersion: cur, latestVersion: null, updateAvailable: false, error: `Could not parse latest ${label} CLI version.` };
    return {
      id,
      currentVersion: cur,
      latestVersion: latest,
      updateAvailable: Boolean(cur && compareSemver(cur, latest) < 0),
    };
  } catch (err) {
    return {
      id,
      currentVersion: cur,
      latestVersion: null,
      updateAvailable: false,
      error: err instanceof Error ? err.message : 'Failed to check for updates.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function updateCli(id: RuntimeId): Promise<CliUpdateResult> {
  if (id === 'opencode') {
    const before = await checkOpenCodeRuntime();
    const prev = before.version && before.version !== 'unavailable' ? before.version : null;
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const run = await probe(npmBin, ['install', '-g', '@opencode/cli@latest'], {
      timeout: 120_000,
      maxBuffer: 256 * 1024,
    });
    const after = await checkOpenCodeRuntime();
    const next = after.version && after.version !== 'unavailable' ? after.version : null;
    const ok = run.code === 0 && after.cli === 'available';
    const lastLine = run.output.trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
    return {
      id,
      ok,
      previousVersion: prev,
      version: next,
      detail: ok
        ? (lastLine || `OpenCode CLI updated to ${next ?? 'latest'}.`)
        : (lastLine || `OpenCode CLI update failed (exit ${String(run.code ?? 'error')}).`),
    };
  }

  if (id === 'agy') {
    const before = await checkAgyVersion();
    const prev = parseSemver(before.version) ?? (before.version !== 'unavailable' ? before.version : null);
    const cmd = wrapCliCommand('agy', config.agyBin, ['update']);
    const run = await probe(cmd.bin, cmd.args, {
      env: applyRunAsEnv(process.env, 'agy'),
      timeout: 120_000,
      maxBuffer: 256 * 1024,
    });
    const after = await checkAgyVersion();
    const next = parseSemver(after.version) ?? (after.version !== 'unavailable' ? after.version : null);
    const ok = run.code === 0 && after.cli === 'available';
    const lastLine = run.output.trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
    return {
      id,
      ok,
      previousVersion: prev,
      version: next,
      detail: ok
        ? (lastLine || `AGY CLI is at ${next ?? 'latest'}.`)
        : (lastLine || `AGY CLI update failed (exit ${String(run.code ?? 'error')}).`),
    };
  }

  const before = await codexRuntime();
  const prev = before.version && before.version !== 'unavailable' ? before.version : null;
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  let run = await probe(npmBin, ['install', '-g', '@openai/codex@latest'], {
    timeout: 120_000,
    maxBuffer: 256 * 1024,
  });
  if (run.code !== 0 && config.codex.bin) {
    const fallback = codexCommand(['update']);
    run = await probe(fallback.bin, fallback.args, {
      env: codexLaunchEnv(),
      timeout: 120_000,
      maxBuffer: 256 * 1024,
    });
  }
  const after = await codexRuntime();
  const next = after.version && after.version !== 'unavailable' ? after.version : null;
  const ok = run.code === 0 && after.cli === 'available';
  const lastLine = run.output.trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
  return {
    id,
    ok,
    previousVersion: prev,
    version: next,
    detail: ok
      ? (lastLine || `Codex CLI updated to ${next ?? 'latest'}.`)
      : (lastLine || `Codex CLI update failed (exit ${String(run.code ?? 'error')}).`),
  };
}
