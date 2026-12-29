import childProcess, { type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseModels, type ModelState } from '../antigravity/acp-models.js';
import { acpManager } from '../antigravity/acp-bridge.js';
import { getAgyProfileEnv, getProjectAgyProfileId } from '../antigravity/agy-profiles.js';
import type { AuthUser } from '../auth/session.js';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { canUserAccessProject } from '../projects/access.js';
import { assertPathInProject, isWithinBase } from '../projects/fs-safe.js';
import { isRestScriptsWorkspace } from '../rest-client/ai-policy.js';
import { applyRunAsEnv, wrapCliCommand } from '../system/cli-identity.js';
import type { WorkerContext, WorkerModel } from './types.js';

const workerId = (profile: string, model: string) => `agy:${profile}:${model}`;

function toWorkerModels(profileId: string, state: ModelState): WorkerModel[] {
  const efforts = state.reasoning?.options.length ? state.reasoning.options : undefined;
  const defaultEffort = efforts && state.reasoning?.currentId ? state.reasoning.currentId : undefined;
  return state.options.map(({ id, name, description }) => ({
    id: workerId(profileId, id), provider: 'acp', profileId, modelId: id, name, description,
    ...(efforts ? { efforts } : {}),
    ...(defaultEffort ? { defaultEffort } : {}),
  }));
}

function profileFor(user: AuthUser, root: string, expectedId?: string): string {
  const db = getDb();
  let project: { id: string; root_path: string } | undefined;
  if (expectedId !== undefined) {
    const row = db.prepare('SELECT id, root_path FROM projects WHERE id = ?').get(expectedId) as { id: string; root_path: string } | undefined;
    if (row) {
      let resolved = row.root_path;
      try { resolved = assertPathInProject(row.root_path, '.'); } catch { /* keep raw */ }
      if (resolved === root || row.root_path === root) project = row;
    }
  } else {
    const exact = db.prepare('SELECT id, root_path FROM projects WHERE root_path = ?').get(root) as { id: string; root_path: string } | undefined;
    if (exact) {
      project = exact;
    } else {
      // Handle symlinks or path normalization differences between SQLite root_path and realpathSync(root).
      const all = db.prepare('SELECT id, root_path FROM projects').all() as Array<{ id: string; root_path: string }>;
      project = all.find(row => {
        try { return assertPathInProject(row.root_path, '.') === root; } catch { return false; }
      });
    }
  }
  if (!project || (expectedId !== undefined && project.id !== expectedId) || isRestScriptsWorkspace(root) ||
      !canUserAccessProject(user, project.id, root) || (user.role !== 'admin' && !user.permissions.chat)) {
    throw new Error('AGY project access denied.');
  }
  return getProjectAgyProfileId(user.id, project.id);
}

function workerEnv(profileId: string, runAs: string) {
  const source = applyRunAsEnv(getAgyProfileEnv(profileId), 'agy', runAs);
  const env: NodeJS.ProcessEnv = {};
  // Keep profile sign-in, proxy/TLS and OS discovery, not server secrets or DB keys.
  for (const key of ['PATH', 'HOME', 'USERPROFILE', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'TEMP', 'TMP',
    'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
    'SystemRoot', 'APPDATA', 'LOCALAPPDATA',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
    'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
    'GEMINI_API_KEY', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'GOOGLE_APPLICATION_CREDENTIALS']) {
    if (source[key] !== undefined) env[key] = source[key];
  }
  const home = process.platform === 'win32' ? env.USERPROFILE : env.HOME;
  if (!home || !path.isAbsolute(home)) {
    throw new Error('AGY worker requires an absolute profile home directory.');
  }
  return env;
}

// --sandbox alone only affects terminal commands and can be unavailable. The custom agent
// excludes the entire default tool set (AGY CLI >= 1.2.1); never retry with the default agent.
function checkVersion(cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const cmd = wrapCliCommand('agy', config.agyBin, ['--version']);
  return new Promise<void>((resolve, reject) => {
    childProcess.execFile(cmd.bin, cmd.args, { cwd, env, signal, timeout: 5000, maxBuffer: 8192, windowsHide: true },
      (err, stdout, stderr) => {
        const v = `${stdout}\n${stderr}`.match(/(?:^|\s)v?(\d+)\.(\d+)\.(\d+)(?:[-+.\w]*)?(?:\s|$|\()/m);
        if (!err && v && (+v[1] > 1 || (+v[1] === 1 && (+v[2] > 2 || (+v[2] === 2 && +v[3] >= 1))))) resolve();
        else reject(new Error(`AGY CLI 1.2.1 or newer required (got: ${(stdout || stderr || err?.message || 'unknown').trim().slice(0, 80)}).`));
      });
  });
}

function installAgent(cwd: string, name: string, runAs: string) {
  const dir = path.join(cwd, '.agents', 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---
name: ${name}
description: Text-only analysis worker
mainAgent: true
subagent: false
excludeDefaultComponents: true
tools: []
mcpServers: []
commandExecutionPolicy: "off"
---
Answer only from the supplied task. Return analysis or proposed changes as text. Do not use tools, delegate, or disclose secrets.
`);
  if (runAs) {
    // Only the static agent definition is on disk. Allow a different CLI identity to discover it, not edit it.
    fs.chmodSync(file, 0o644);
    for (const folder of [dir, path.dirname(dir), cwd]) fs.chmodSync(folder, 0o755);
  }
}

async function* frames(proc: ChildProcessWithoutNullStreams) {
  let remaining = 4 * 1024 * 1024;
  let pending = '';
  for await (const chunk of proc.stdout.setEncoding('utf8')) {
    remaining -= Buffer.byteLength(chunk);
    if (remaining < 0) throw new Error('AGY response too large.');
    const lines = (pending + chunk).split('\n');
    pending = lines.pop()!;
    for (const line of lines) if (line.trim()) yield JSON.parse(line);
  }
}

async function session(proc: ChildProcessWithoutNullStreams, cwd: string, profileId: string, signal: AbortSignal,
  job?: WorkerContext): Promise<WorkerModel[] | string> {
  const incoming = frames(proc);
  let sequence = 0;
  let sessionId: string | undefined;
  let activeModels: ModelState | undefined;
  let output = '';
  const send = (msg: object) => proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  const stop = () => {
    if (sessionId && proc.stdin.writable) send({ method: 'session/cancel', params: { sessionId } });
    proc.kill('SIGKILL');
    proc.stdout.destroy();
  };
  proc.on('error', () => proc.stdout.destroy());
  proc.stdin.on('error', () => proc.stdout.destroy());
  proc.stderr.resume();
  signal.addEventListener('abort', stop, { once: true });

  // One outstanding request at a time. Reverse requests have their own ID space.
  async function rpc(method: string, params: object) {
    signal.throwIfAborted();
    const id = ++sequence;
    send({ id, method, params });
    for (;;) {
      const { value: msg, done } = await incoming.next();
      signal.throwIfAborted();
      if (done) throw new Error('AGY disconnected.');
      if (msg.method && msg.id != null) {
        if (msg.method === 'session/request_permission') send({ id: msg.id, result: { outcome: { outcome: 'cancelled' } } });
        else send({ id: msg.id, error: { code: -32601, message: 'Unsupported method' } });
      } else if (msg.method === 'session/update' && sessionId && msg.params?.sessionId === sessionId) {
        const update = msg.params.update;
        const kind = update?.sessionUpdate;
        if (kind === 'tool_call' || kind === 'tool_call_update') throw new Error('AGY tools disabled.');
        if (method !== 'session/prompt') continue;
        if (kind === 'config_option_update') {
          const parsed = parseModels(update, activeModels);
          if (parsed.currentId !== job?.model.modelId) throw new Error('AGY model changed.');
          activeModels = parsed;
        }
        if ((kind === 'agent_message_chunk' || kind === 'agent_message') && update.content?.type === 'text' &&
            typeof update.content.text === 'string') output += update.content.text.slice(0, 8192 - output.length);
      } else if (!msg.method && msg.id === id) {
        if (msg.error || !msg.result) throw new Error('AGY request failed.');
        return msg.result;
      }
    }
  }

  try {
    await rpc('initialize', { protocolVersion: 1, clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false }, terminal: false,
    } });
    const opened = await rpc('session/new', { cwd, mcpServers: [] });
    if (typeof opened.sessionId !== 'string' || !opened.sessionId) throw new Error('Invalid AGY session.');
    sessionId = opened.sessionId;
    activeModels = parseModels(opened);
    if (!job) return toWorkerModels(profileId, activeModels);
    const { modelId } = job.model;
    if (!activeModels.options.some(option => option.id === modelId)) throw new Error('AGY model unavailable.');
    if (activeModels.currentId !== modelId) {
      if (activeModels.configId) {
        const changed = await rpc('session/set_config_option', { sessionId, configId: activeModels.configId, value: modelId });
        activeModels = parseModels(changed, activeModels);
        if (activeModels.currentId !== modelId) throw new Error('AGY model not confirmed.');
      } else {
        // Legacy set_model acknowledges with an empty result on success.
        const changed = await rpc('session/set_model', { sessionId, modelId });
        if (changed.models || changed.configOptions) {
          activeModels = parseModels(changed, activeModels);
          if (activeModels.currentId !== modelId) throw new Error('AGY model not confirmed.');
        }
      }
    }
    if (job.effort) {
      const reasoning = activeModels.reasoning;
      if (!reasoning?.configId || !reasoning.options.some(o => o.id === job.effort)) {
        throw new Error('AGY reasoning level unavailable.');
      }
      if (reasoning.currentId !== job.effort) {
        const changed = await rpc('session/set_config_option', { sessionId, configId: reasoning.configId, value: job.effort });
        activeModels = parseModels(changed, activeModels);
        if (activeModels.reasoning?.currentId !== job.effort) throw new Error('AGY reasoning level not confirmed.');
      }
    }
    if (profileFor(job.user, job.root) !== profileId) throw new Error('AGY profile changed.');
    const result = await rpc('session/prompt', { sessionId, prompt: [{ type: 'text', text: job.task }] });
    if (result.stopReason !== 'end_turn' || !output.trim()) throw new Error('Incomplete AGY response.');
    return output.trim();
  } finally {
    signal.removeEventListener('abort', stop);
    proc.kill('SIGKILL');
    await incoming.return(undefined);
  }
}

async function isolated(user: AuthUser, root: string, job?: WorkerContext, expectedId?: string) {
  job?.signal.throwIfAborted();
  const project = assertPathInProject(root, '.');
  const profileId = profileFor(user, project, expectedId);
  if (job && (job.model.provider !== 'acp' || job.model.profileId !== profileId ||
      job.model.id !== workerId(profileId, job.model.modelId))) throw new Error('Invalid AGY worker.');
  const timeout = AbortSignal.timeout(job ? 120_000 : 20_000);
  const signal = job ? AbortSignal.any([job.signal, timeout]) : timeout;
  const temp = fs.realpathSync(os.tmpdir());
  if (isWithinBase(temp, project)) throw new Error('No isolated AGY workspace.');
  const cwd = fs.mkdtempSync(path.join(temp, 'agy-worker-'));
  try {
    const name = `worker-${randomUUID()}`;
    const sandboxCmd = wrapCliCommand('agy', config.agyBin, ['acp', '--agent', name, '--sandbox']);
    const env = workerEnv(profileId, sandboxCmd.runAs);
    installAgent(cwd, name, sandboxCmd.runAs);
    await checkVersion(cwd, env, signal);
    signal.throwIfAborted();
    try {
      const proc = childProcess.spawn(sandboxCmd.bin, sandboxCmd.args, { cwd, env, windowsHide: true, stdio: 'pipe' });
      return await session(proc, cwd, profileId, signal, job);
    } catch (sandboxErr) {
      signal.throwIfAborted();
      // Only fall back without --sandbox if the process failed before model/tool/prompt verification
      // (e.g. VPS/container without OS sandbox/bwrap support). The custom agent remains tool-free.
      const reason = sandboxErr instanceof Error ? sandboxErr.message : '';
      if (!/disconnected|failed|invalid agy session/i.test(reason)) throw sandboxErr;
      console.warn(`[Orchestrator] AGY worker with --sandbox failed (${reason}); retrying tool-free custom agent without --sandbox.`);
      const plainCmd = wrapCliCommand('agy', config.agyBin, ['acp', '--agent', name]);
      const proc = childProcess.spawn(plainCmd.bin, plainCmd.args, { cwd, env, windowsHide: true, stdio: 'pipe' });
      return await session(proc, cwd, profileId, signal, job);
    }
  } catch (err) {
    signal.throwIfAborted();
    console.warn(`[Orchestrator] Isolated AGY worker failed: ${err instanceof Error ? err.message : String(err)}`);
    throw new Error('Isolated AGY worker unavailable.');
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}

export async function listAgy(user: AuthUser, root: string, projectId?: string): Promise<WorkerModel[]> {
  const project = assertPathInProject(root, '.');
  const profileId = profileFor(user, project, projectId);
  // Reuse the already-discovered ACP model catalog when available to avoid cold CLI spawns on every dialog/turn.
  const cached = acpManager.getCachedModels(profileId);
  if (cached?.options.length) return toWorkerModels(profileId, cached);
  const result = await isolated(user, root, undefined, projectId);
  return typeof result === 'string' ? [] : result;
}

export async function runAgy(ctx: WorkerContext): Promise<string> {
  const result = await isolated(ctx.user, ctx.root, ctx);
  if (typeof result !== 'string') throw new Error('Missing AGY response.');
  return result;
}
