import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { applyRunAsEnv, wrapCliCommand } from '../system/cli-identity.js';
import { fetchAgyProfileQuota, invalidateAgyProfileQuota } from '../system/agy-quota-cache.js';
import { logAudit, requireAdmin } from '../auth/session.js';
import { getProjectById } from '../projects/routes.js';
import {
  agyProfileExists,
  createAgyProfile,
  deleteAgyProfile,
  getActiveAgyProfileId,
  getAgyProfileEnv,
  getAgyRouting,
  listAgyProfiles,
  renameAgyProfile,
  setActiveAgyProfile,
  setAgyRoutingFallback,
  setProjectsAgyProfile,
} from './agy-profiles.js';

export type AgyAuthState = 'idle' | 'awaiting_auth' | 'completed' | 'failed';

interface AuthSessionStatus {
  state: AgyAuthState;
  profileId: string;
  authUrl: string | null;
  expectedPort: number | null;
  logs: string[];
  exitCode: number | null;
  error: string | null;
}

const CreateProfileSchema = z.object({
  name: z.string().trim().min(1).max(64),
});

const StartAuthSchema = z.object({
  profileId: z.string().trim().min(1).max(64).optional(),
}).optional();

const MAX_LOG_LINES = 200;
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const ANSI_RE = /\x1B\[[0-9;]*[A-Za-z]/g;
const OAUTH_URL_RE = /https:\/\/(?:accounts\.google\.com|[^\s"'<>]*(?:oauth|auth|login))[^\s"'<>]*/i;

const CallbackSchema = z.object({
  input: z.string().trim().min(1).max(4096),
});

let activeProc: ChildProcessWithoutNullStreams | null = null;
let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

const status: AuthSessionStatus = {
  state: 'idle',
  profileId: 'default',
  authUrl: null,
  expectedPort: null,
  logs: [],
  exitCode: null,
  error: null,
};

function stripAnsi(line: string): string {
  return line.replace(ANSI_RE, '').trimEnd();
}

function appendLog(line: string): void {
  const clean = stripAnsi(line);
  if (!clean) return;
  status.logs.push(clean);
  if (status.logs.length > MAX_LOG_LINES) {
    status.logs.splice(0, status.logs.length - MAX_LOG_LINES);
  }

  if (!status.authUrl) {
    const match = clean.match(OAUTH_URL_RE);
    if (match) {
      const candidate = match[0].replace(/[).,:'"]+$/, '');
      status.authUrl = candidate;
      try {
        const parsed = new URL(candidate);
        const redirectUri = parsed.searchParams.get('redirect_uri');
        if (redirectUri) {
          const redir = new URL(redirectUri);
          if (
            redir.protocol === 'http:' &&
            (redir.hostname === 'localhost' || redir.hostname === '127.0.0.1') &&
            redir.port
          ) {
            const portNum = Number(redir.port);
            if (Number.isInteger(portNum) && portNum >= 1024 && portNum <= 65535) {
              status.expectedPort = portNum;
            }
          }
        }
      } catch {
        // Ignore malformed redirect_uri
      }
    }
  }
}

function clearTimers(): void {
  if (timeoutHandle) {
    clearTimeout(timeoutHandle);
    timeoutHandle = null;
  }
}

export function stopAgyAuthProcess(): void {
  clearTimers();
  if (activeProc && !activeProc.killed) {
    activeProc.kill('SIGTERM');
    const proc = activeProc;
    setTimeout(() => {
      if (!proc.killed) {
        try {
          proc.kill('SIGKILL');
        } catch {
          // Ignore
        }
      }
    }, 1000);
  }
  activeProc = null;
}

function startAgyLoginProcess(profileId?: string): void {
  stopAgyAuthProcess();

  const resolvedProfileId = profileId && agyProfileExists(profileId) ? profileId : getActiveAgyProfileId();
  status.state = 'awaiting_auth';
  status.profileId = resolvedProfileId;
  status.authUrl = null;
  status.expectedPort = null;
  status.logs = [];
  status.exitCode = null;
  status.error = null;

  const authCmd = wrapCliCommand('agy', config.agyBin, ['acp', '--login']);
  const proc = spawn(authCmd.bin, authCmd.args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: applyRunAsEnv({
      ...getAgyProfileEnv(resolvedProfileId),
      NO_BROWSER: '1',
      BROWSER: 'true',
    }, 'agy'),
    windowsHide: true,
  });
  activeProc = proc;

  timeoutHandle = setTimeout(() => {
    if (activeProc === proc) {
      appendLog('[timeout] Login process timed out after 5 minutes.');
      status.error = 'Login process timed out after 5 minutes.';
      status.state = 'failed';
      stopAgyAuthProcess();
    }
  }, LOGIN_TIMEOUT_MS);

  const outRl = readline.createInterface({ input: proc.stdout });
  outRl.on('line', (line) => appendLog(line));

  const errRl = readline.createInterface({ input: proc.stderr });
  errRl.on('line', (line) => appendLog(line));

  proc.on('error', (err) => {
    clearTimers();
    if (activeProc === proc) activeProc = null;
    status.state = 'failed';
    status.error = `Failed to start "${config.agyBin} acp --login": ${err.message}`;
    appendLog(`[error] ${status.error}`);
  });

  proc.on('exit', (code) => {
    clearTimers();
    if (activeProc === proc) activeProc = null;
    status.exitCode = code ?? null;
    if (status.state === 'awaiting_auth') {
      status.state = code === 0 ? 'completed' : 'failed';
      if (code === 0) {
        invalidateAgyProfileQuota(resolvedProfileId);
        void fetchAgyProfileQuota(resolvedProfileId, true);
      } else if (!status.error) {
        status.error = `Process exited with code ${code ?? 'unknown'}`;
      }
    }
  });
}

function snapshotStatus(): AuthSessionStatus {
  return {
    state: status.state,
    profileId: status.profileId,
    authUrl: status.authUrl,
    expectedPort: status.expectedPort,
    logs: [...status.logs],
    exitCode: status.exitCode,
    error: status.error,
  };
}

export async function registerAgyAuthRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/agy/profiles', { preHandler: requireAdmin }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      activeProfileId: getActiveAgyProfileId(),
      profiles: listAgyProfiles(),
    };
  });

  app.get('/api/agy/routing', { preHandler: requireAdmin }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return getAgyRouting();
  });

  app.put('/api/agy/routing/fallback', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = z.object({ fallback: z.enum(['user', 'workspace']) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid AGY fallback' });
    setAgyRoutingFallback(parsed.data.fallback);
    logAudit(req.authUser!.id, 'agy.routing_fallback', parsed.data.fallback, req.ip);
    return getAgyRouting();
  });

  app.put('/api/agy/routing/projects', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = z.object({
      projectIds: z.array(z.string().trim().min(1).max(64)).min(1).max(1000),
      profileId: z.string().trim().min(1).max(64).nullable(),
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid AGY profile assignment' });
    const profileId = parsed.data.profileId;
    const projectIds = [...new Set(parsed.data.projectIds)];
    if (projectIds.some((id) => !getProjectById(id))) return reply.code(404).send({ error: 'One or more projects were not found' });
    if (profileId !== null && !agyProfileExists(profileId)) return reply.code(404).send({ error: 'AGY profile not found' });
    setProjectsAgyProfile(projectIds, profileId);
    logAudit(req.authUser!.id, 'agy.project_profile_bulk', `${projectIds.join(', ')}: ${profileId ?? 'fallback'}`, req.ip);
    return getAgyRouting();
  });

  app.put('/api/agy/routing/projects/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = z.object({ profileId: z.string().trim().min(1).max(64).nullable() }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid AGY profile assignment' });
    if (!getProjectById(id)) return reply.code(404).send({ error: 'Project not found' });
    const { profileId } = parsed.data;
    if (profileId !== null && !agyProfileExists(profileId)) return reply.code(404).send({ error: 'AGY profile not found' });
    setProjectsAgyProfile([id], profileId);
    logAudit(req.authUser!.id, 'agy.project_profile', `${id}: ${profileId ?? 'fallback'}`, req.ip);
    return getAgyRouting();
  });

  app.post('/api/agy/profiles', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = CreateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Profile name must be 1–64 characters' });
    }
    try {
      const profile = createAgyProfile(parsed.data.name);
      logAudit(req.authUser!.id, 'agy.profile_create', `${profile.name} (${profile.id})`, req.ip);
      return reply.code(201).send({
        profile,
        activeProfileId: getActiveAgyProfileId(),
        profiles: listAgyProfiles(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not create profile';
      return reply.code(400).send({ error: msg });
    }
  });

  app.patch('/api/agy/profiles/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = CreateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Profile name must be 1–64 characters' });
    }
    try {
      const profile = renameAgyProfile(id, parsed.data.name);
      logAudit(req.authUser!.id, 'agy.profile_rename', `${profile.name} (${profile.id})`, req.ip);
      return {
        profile,
        activeProfileId: getActiveAgyProfileId(),
        profiles: listAgyProfiles(),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not rename profile';
      return reply.code(msg === 'AGY profile not found' ? 404 : 400).send({ error: msg });
    }
  });

  app.post('/api/agy/profiles/:id/activate', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const activeProfileId = setActiveAgyProfile(id);
      logAudit(req.authUser!.id, 'agy.profile_activate', activeProfileId, req.ip);
      return { activeProfileId, profiles: listAgyProfiles() };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not activate profile';
      return reply.code(404).send({ error: msg });
    }
  });

  app.delete('/api/agy/profiles/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      if (status.state === 'awaiting_auth' && status.profileId === id) {
        stopAgyAuthProcess();
        status.state = 'idle';
      }
      deleteAgyProfile(id);
      logAudit(req.authUser!.id, 'agy.profile_delete', id, req.ip);
      return { activeProfileId: getActiveAgyProfileId(), profiles: listAgyProfiles(), routing: getAgyRouting() };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not delete profile';
      return reply.code(400).send({ error: msg });
    }
  });

  app.get('/api/agy/auth/status', { preHandler: requireAdmin }, async () => {
    return snapshotStatus();
  });

  app.post('/api/agy/auth/start', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = StartAuthSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid auth start payload' });
    }
    const requestedProfileId = parsed.data?.profileId;
    if (requestedProfileId && !agyProfileExists(requestedProfileId)) {
      return reply.code(404).send({ error: 'AGY profile not found' });
    }
    startAgyLoginProcess(requestedProfileId);
    logAudit(req.authUser!.id, 'agy.auth_start', `${config.agyBin} (profile=${status.profileId})`, req.ip);

    // Wait up to 2.5s for authUrl or early exit so the UI gets the link immediately when available
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      if (status.authUrl || status.state !== 'awaiting_auth') {
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    return snapshotStatus();
  });

  app.post('/api/agy/auth/callback', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = CallbackSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Callback URL or authorization code is required' });
    }

    const input = parsed.data.input;

    if (/^https?:\/\//i.test(input)) {
      let url: URL;
      try {
        url = new URL(input);
      } catch {
        return reply.code(400).send({ error: 'Invalid callback URL format' });
      }

      const port = Number(url.port);
      const validHost = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
      const validProto = url.protocol === 'http:';
      const validPort =
        Number.isInteger(port) && port >= 1024 && port <= 65535 && port !== config.port;
      const matchesExpected = status.expectedPort === null || port === status.expectedPort;

      if (!validProto || !validHost || !validPort || !matchesExpected) {
        return reply.code(400).send({
          error: 'Invalid callback URL: must match the active localhost OAuth port',
        });
      }

      const target = `http://127.0.0.1:${port}${url.pathname}${url.search}`;
      try {
        const res = await fetch(target, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(10_000),
        });
        appendLog(`[callback] Relayed to localhost:${port} -> HTTP ${res.status}`);
        logAudit(req.authUser!.id, 'agy.auth_callback', `port=${port} status=${res.status}`, req.ip);
        return { ok: true, mode: 'loopback', status: res.status };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Loopback request failed';
        return reply.code(502).send({ error: `Failed to reach localhost:${port}: ${message}` });
      }
    }

    // Raw authorization code -> write to active process stdin
    if (!activeProc || activeProc.killed) {
      return reply.code(400).send({
        error: 'No active login process is running. Start AGY Login first.',
      });
    }

    activeProc.stdin.write(input + '\n', 'utf8');
    appendLog('[callback] Authorization code sent to agy stdin.');
    logAudit(req.authUser!.id, 'agy.auth_code', 'stdin', req.ip);
    return { ok: true, mode: 'stdin' };
  });

  app.post('/api/agy/auth/cancel', { preHandler: requireAdmin }, async (req) => {
    stopAgyAuthProcess();
    status.state = 'idle';
    status.error = null;
    appendLog('[cancelled] Login process cancelled by user.');
    logAudit(req.authUser!.id, 'agy.auth_cancel', '', req.ip);
    return snapshotStatus();
  });
}
