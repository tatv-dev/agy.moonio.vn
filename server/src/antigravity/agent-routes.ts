import { config } from '../config.js';
import { workerCatalog } from '../orchestration/registry.js';
import { publicModel } from '../orchestration/turn.js';
import { resolveProfile, sessionProfile } from '../codex/profiles.js';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { logAudit, requireAdmin, requireAnyChatAccess, requireAuth, requireChatAccess, type AuthUser } from '../auth/session.js';
import { getProjectById } from '../projects/routes.js';
import { canUserAccessProject, listUserAllowedPaths, listUserProjectIds } from '../projects/access.js';
import { isRestScriptsWorkspace } from '../rest-client/ai-policy.js';
import { acpManager } from './acp-bridge.js';
import { codexFor, deleteCodexSession, getCodexLiveStatus } from '../codex/provider.js';
import { deriveSessionTitle, isDefaultSessionTitle } from './session-title.js';
import { clearSessionHandoff, markSessionHandoff } from './session-handoff.js';
import { getProjectAgyProfileId } from './agy-profiles.js';
import { listLocalModels } from '../local/inference.js';
import { localManager } from './local-runtime.js';
import { isValidTerminalId, ptyManager } from './pty-manager.js';
import { externalManager } from '../external/runtime.js';
import { opencodeManager } from '../orchestration/opencode-runtime.js';
import { listOpenCodeModels } from '../orchestration/opencode-worker.js';
import { listExternalCatalogModels } from '../external/store.js';
import { compactSession, computeContextUsage } from './session-compaction.js';
import { askSideQuestion } from './session-btw.js';
import { extractSessionLesson, saveSessionLesson } from './session-learn.js';
import { listSessionCheckpoints, rewindSessionToCheckpoint } from './session-checkpoints.js';
import { ALLOWED_INIT_TARGETS, scanProjectForInit, writeInitGuide } from '../projects/init-guide.js';

const LocalModelId = z.string().trim().min(1).max(256);
const ExternalModelId = z.string().trim().min(1).max(256);
const SwitchProviderSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.enum(['acp', 'codex']), codexProfileId: z.string().min(1).max(64).optional() }),
  z.object({ mode: z.literal('local'), modelId: LocalModelId }),
  z.object({ mode: z.literal('external'), modelId: ExternalModelId }),
  z.object({ mode: z.literal('opencode'), modelId: ExternalModelId }),
]);

const CreateSessionSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  mode: z.enum(['acp', 'headless', 'codex', 'local', 'external', 'opencode']).default('acp'),
  modelId: LocalModelId.optional(),
  codexProfileId: z.string().min(1).max(64).optional(),
}).refine(session => (session.mode !== 'local' && session.mode !== 'external' && session.mode !== 'opencode') || session.modelId !== undefined);

const LOCAL_UNAVAILABLE = 'The local inference service is unavailable.';

function getLiveStatus(sessionId: string, mode: string) {
  if (mode === 'local') return localManager.getLiveStatus(sessionId);
  if (mode === 'external') return externalManager.getLiveStatus(sessionId);
  if (mode === 'opencode') return opencodeManager.getLiveStatus(sessionId);
  if (mode === 'codex') return getCodexLiveStatus(sessionId);
  return acpManager.getLiveStatus(sessionId);
}

function canUserUseProjectChat(user: AuthUser, rootPath: string | null | undefined): boolean {
  if (user.role === 'admin' || user.permissions.chat) return true;
  if (user.permissions.chatRest && rootPath && isRestScriptsWorkspace(rootPath)) return true;
  return false;
}

export async function registerAgentRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/projects/:id/orchestration/models', {
    preHandler: requireChatAccess, config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    const project = getProjectById(id);
    if (!project || !canUserAccessProject(req.authUser!, id) || isRestScriptsWorkspace(project.root_path)) {
      return reply.code(403).send({ error: 'Delegation unavailable for this project.' });
    }
    const models = await workerCatalog(req.authUser!, project.root_path, id);
    return { models: models.map(publicModel) };
  });

  app.get('/api/local/models', {
    onRequest: async (_req, reply) => { reply.header('Cache-Control', 'no-store'); },
    preHandler: requireAnyChatAccess,
  }, async (_req, reply) => {
    try {
      return { models: await listLocalModels() };
    } catch {
      return reply.code(503).send({ error: LOCAL_UNAVAILABLE });
    }
  });

  app.get('/api/agy/models', { preHandler: requireAnyChatAccess, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const query = z.object({ projectId: z.string().min(1).optional(), load: z.enum(['auto', 'refresh']).optional() }).safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: 'Invalid project ID' });
    const { projectId } = query.data;
    const project = projectId ? getProjectById(projectId) : null;
    if (projectId && !project) return reply.code(404).send({ error: 'Project not found' });
    if (projectId && !canUserAccessProject(req.authUser!, projectId)) return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    if (project && !canUserUseProjectChat(req.authUser!, project.root_path)) {
      return reply.code(403).send({ error: 'Access denied: CHAT permission is required for this project' });
    }
    const profileId = getProjectAgyProfileId(req.authUser!.id, projectId);
    const cached = acpManager.getCachedModels(profileId);
    const { load } = query.data;
    if (!load || (cached?.options.length && load !== 'refresh')) return { models: cached };
    const user = req.authUser!;
    const root = project?.root_path ?? (
      !user.permissions.chat && user.permissions.chatRest
        ? config.restScriptsDir
        : user.role === 'admin'
          ? config.allowedRoots[0]
          : listUserAllowedPaths(user.id)[0] ?? listUserProjectIds(user.id).map(getProjectById).find(Boolean)?.root_path
    );
    if (!root) return reply.code(409).send({ error: 'Open an assigned project to load Gemini models.' });
    try {
      const models = await acpManager.loadModels(profileId, root);
      return { models: models ?? cached };
    } catch {
      return reply.code(503).send({ error: 'Could not load Gemini models. Check Antigravity sign-in and CLI access.' });
    }
  });

  app.get('/api/projects/:id/sessions', { preHandler: requireAnyChatAccess }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    if (!canUserAccessProject(req.authUser!, id)) return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    if (!canUserUseProjectChat(req.authUser!, project.root_path)) {
      return reply.code(403).send({ error: 'Access denied: CHAT permission is required for this project' });
    }

    const db = getDb();
    const isAdmin = req.authUser!.role === 'admin';
    const rows = db
      .prepare(
        `SELECT s.id, s.project_id, s.user_id, u.username AS owner_username, u.role AS owner_role,
                (SELECT profile_id FROM codex_sessions WHERE session_id = s.id) AS codexProfileId,
                (SELECT model_id FROM codex_sessions WHERE session_id = s.id) AS codex_model_id,
                s.title, s.mode, s.local_model_id, s.external_model_id, s.model_id,
                s.input_tokens, s.output_tokens, s.status, s.created_at, s.updated_at,
                EXISTS (SELECT 1 FROM agent_messages m WHERE m.agent_session_id = s.id) AS has_messages
         FROM agent_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.project_id = ?${isAdmin ? '' : ' AND s.user_id = ?'}
         ORDER BY s.updated_at DESC`,
      )
      .all(...(isAdmin ? [id] : [id, req.authUser!.id])) as Array<{
        id: string;
        project_id: string;
        user_id: string;
        owner_username: string;
        owner_role: string;
        codex_model_id: string | null;
        title: string;
        mode: string;
        local_model_id: string | null;
        external_model_id: string | null;
        model_id: string | null;
        input_tokens: number;
        output_tokens: number;
        status: string;
        created_at: number;
        updated_at: number;
        has_messages: number;
      }>;
    const sessions = rows
      .map(({ has_messages, codex_model_id, ...s }) => {
        const liveStatus = getLiveStatus(s.id, s.mode);
        const status = liveStatus ?? (s.status === 'running' ? 'idle' : s.status);
        let title = s.title;
        if (has_messages && isDefaultSessionTitle(title)) {
          const firstUser = db
            .prepare("SELECT content_json FROM agent_messages WHERE agent_session_id = ? AND role = 'user' ORDER BY created_at ASC LIMIT 1")
            .get(s.id) as { content_json?: string } | undefined;
          if (firstUser?.content_json) {
            try {
              const parsed = JSON.parse(firstUser.content_json) as { text?: string; attachments?: Array<{ name?: string }> };
              const names = Array.isArray(parsed.attachments)
                ? parsed.attachments.map((a) => (typeof a?.name === 'string' ? a.name : '')).filter(Boolean)
                : [];
              const derived = deriveSessionTitle(typeof parsed.text === 'string' ? parsed.text : '', names);
              if (derived) {
                title = derived;
                db.prepare('UPDATE agent_sessions SET title = ? WHERE id = ?').run(derived, s.id);
              }
            } catch {
              // Keep existing title if content_json is malformed
            }
          }
        }
        const resolvedModelId =
          s.model_id ||
          codex_model_id ||
          (s.external_model_id ? s.external_model_id.replace(/^ext:[^:]+:/, '') : null) ||
          s.local_model_id ||
          null;
        return {
          ...s,
          title,
          status,
          model_id: resolvedModelId,
          input_tokens: Number(s.input_tokens ?? 0),
          output_tokens: Number(s.output_tokens ?? 0),
          has_messages,
        };
      })
      .filter((s) => s.has_messages || s.status === 'running')
      .map(({ has_messages: _hm, ...s }) => s);
    return { sessions };
  });

  app.post('/api/projects/:id/sessions', { preHandler: requireAnyChatAccess }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    if (!canUserAccessProject(req.authUser!, id)) return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    if (!canUserUseProjectChat(req.authUser!, project.root_path)) {
      return reply.code(403).send({ error: 'Access denied: CHAT permission is required for this project' });
    }

    const parsed = CreateSessionSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid session payload' });

    const db = getDb();
    const now = Date.now();
    const sessionId = crypto.randomUUID();
    const title = parsed.data.title || `Session ${new Date(now).toISOString().slice(11, 16)}`;
    const localModelId = parsed.data.mode === 'local' ? parsed.data.modelId! : null;
    const externalModelId = parsed.data.mode === 'external' ? parsed.data.modelId! : null;
    const opencodeModelId = parsed.data.mode === 'opencode' ? parsed.data.modelId! : null;
    if (localModelId) {
      const models = await listLocalModels().catch(() => null);
      if (!models) return reply.code(503).send({ error: LOCAL_UNAVAILABLE });
      if (!models.some(model => model.id === localModelId)) return reply.code(400).send({ error: 'Choose a listed local model.' });
      if (!getProjectById(id)) return reply.code(404).send({ error: 'Project not found' });
      if (!canUserAccessProject(req.authUser!, id)) return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    }
    if (externalModelId) {
      const extModels = listExternalCatalogModels();
      if (!extModels.some(model => model.id === externalModelId)) {
        return reply.code(400).send({ error: 'Choose an enabled external model.' });
      }
    }
    if (opencodeModelId) {
      const ocModels = await listOpenCodeModels().catch(() => []);
      if (!ocModels.some(model => model.modelId === opencodeModelId)) {
        return reply.code(400).send({ error: 'Choose a listed OpenCode CLI model.' });
      }
    }

    let profileId: string | undefined;
    let accountKey: string | null = null;
    if (parsed.data.mode === 'codex') {
      profileId = resolveProfile(req.authUser!, parsed.data.codexProfileId);
      if (!profileId) return reply.code(403).send({ error: 'Codex profile access denied.' });
      accountKey = await codexFor(profileId).connectedKey().catch(() => null);
      if (!resolveProfile(req.authUser!, profileId)) return reply.code(403).send({ error: 'Codex profile access denied.' });
      if (!accountKey) return reply.code(409).send({ error: 'Connect ChatGPT in Settings before starting a Codex conversation.' });
    }
    db.transaction(() => {
      db.prepare('INSERT INTO agent_sessions (id, project_id, user_id, title, mode, status, acp_session_id, local_model_id, external_model_id, model_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)')
        .run(sessionId, id, req.authUser!.id, title, parsed.data.mode, 'idle', localModelId, externalModelId, opencodeModelId, now, now);
      if (accountKey) db.prepare('INSERT INTO codex_sessions (session_id, account_key, profile_id) VALUES (?, ?, ?)').run(sessionId, accountKey, profileId);
    })();

    const session = db.prepare('SELECT *, (SELECT profile_id FROM codex_sessions WHERE session_id = agent_sessions.id) AS codexProfileId FROM agent_sessions WHERE id = ?').get(sessionId);
    return { session };
  });

  app.get('/api/sessions/:sessionId', { preHandler: requireAnyChatAccess }, async (req, reply) => {
    const { sessionId } = req.params as { sessionId: string };
    const db = getDb();
    const isAdmin = req.authUser!.role === 'admin';
    const session = db
      .prepare(
        `SELECT s.*, (SELECT profile_id FROM codex_sessions WHERE session_id = s.id) AS codexProfileId, u.username AS owner_username, u.role AS owner_role
         FROM agent_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.id = ?${isAdmin ? '' : ' AND s.user_id = ?'}`,
      )
      .get(...(isAdmin ? [sessionId] : [sessionId, req.authUser!.id])) as { project_id: string } | undefined;
    if (!session) return reply.code(404).send({ error: 'Session not found' });
    if (!canUserAccessProject(req.authUser!, session.project_id)) {
      return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    }
    const sessionProject = getProjectById(session.project_id);
    if (!canUserUseProjectChat(req.authUser!, sessionProject?.root_path)) {
      return reply.code(403).send({ error: 'Access denied: CHAT permission is required for this project' });
    }
    return { session };
  });

  app.post('/api/sessions/:sessionId/provider', { preHandler: requireAnyChatAccess }, async (req, reply) => {
    const { sessionId } = req.params as { sessionId: string };
    const parsed = SwitchProviderSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid provider mode' });

    const db = getDb();
    const findOwnedSession = () => db
      .prepare('SELECT mode, project_id, local_model_id, external_model_id FROM agent_sessions WHERE id = ? AND user_id = ?')
      .get(sessionId, req.authUser!.id) as { mode: string; project_id: string; local_model_id: string | null; external_model_id: string | null } | undefined;
    const existing = findOwnedSession();
    if (!existing) return reply.code(404).send({ error: 'Session not found' });
    if (!canUserAccessProject(req.authUser!, existing.project_id)) {
      return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    }
    const existingProject = getProjectById(existing.project_id);
    if (!canUserUseProjectChat(req.authUser!, existingProject?.root_path)) {
      return reply.code(403).send({ error: 'Access denied: CHAT permission is required for this project' });
    }

    const busy = { error: 'Wait for the current turn to finish before switching providers or models.' };
    if (getLiveStatus(sessionId, existing.mode) === 'running') return reply.code(409).send(busy);

    const targetMode = parsed.data.mode;
    if (existing.mode === 'local' && targetMode !== 'local') {
      return reply.code(409).send({ error: 'Start a new cloud conversation to keep local chat history private.' });
    }
    const localModelId = targetMode === 'local' ? parsed.data.modelId : null;
    const externalModelId = targetMode === 'external' ? parsed.data.modelId : null;
    const opencodeModelId = targetMode === 'opencode' ? parsed.data.modelId : null;
    let profileId: string | undefined;
    let accountKey: string | null = null;
    let localModels: Awaited<ReturnType<typeof listLocalModels>> | null = null;
    if (localModelId) {
      localModels = await listLocalModels().catch(() => null);
      if (!localModels) return reply.code(503).send({ error: LOCAL_UNAVAILABLE });
      if (!localModels.some(model => model.id === localModelId)) return reply.code(400).send({ error: 'Choose a listed local model.' });
    }
    if (externalModelId) {
      if (!listExternalCatalogModels().some(model => model.id === externalModelId)) {
        return reply.code(400).send({ error: 'Choose an enabled external model.' });
      }
    }
    if (parsed.data.mode === 'codex') {
      const bound = sessionProfile(sessionId);
      if (bound && parsed.data.codexProfileId && bound !== parsed.data.codexProfileId) return reply.code(409).send({ error: 'Start a new conversation to change Codex accounts.' });
      profileId = resolveProfile(req.authUser!, bound ?? parsed.data.codexProfileId);
      if (!profileId) return reply.code(403).send({ error: 'Codex profile access denied.' });
      accountKey = await codexFor(profileId).connectedKey().catch(() => null);
      if (!resolveProfile(req.authUser!, profileId)) return reply.code(403).send({ error: 'Codex profile access denied.' });
      if (!accountKey) return reply.code(409).send({ error: 'Connect ChatGPT in Settings before switching to Codex.' });
      if (bound && !db.prepare('SELECT 1 FROM codex_sessions WHERE session_id = ? AND account_key = ?').get(sessionId, accountKey)) {
        return reply.code(409).send({ error: 'The Codex account has changed. Start a new conversation.' });
      }
    }

    // Catalog and account lookups yield; do not tear down a newer provider or active turn.
    const current = findOwnedSession();
    if (!current) return reply.code(404).send({ error: 'Session not found' });
    if (!canUserAccessProject(req.authUser!, current.project_id)) {
      return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    }
    if (current.mode !== existing.mode || current.local_model_id !== existing.local_model_id) {
      return reply.code(409).send({ error: 'The provider or model changed. Refresh and try again.' });
    }
    if (getLiveStatus(sessionId, current.mode) === 'running') return reply.code(409).send(busy);

    if (current.mode !== targetMode) {
      localManager.stopSession(sessionId);
      acpManager.stopSession(sessionId);
      externalManager.stopSession(sessionId);
      deleteCodexSession(sessionId);

      const now = Date.now();
      db.transaction(() => {
        db.prepare('UPDATE agent_sessions SET mode = ?, status = ?, acp_session_id = NULL, local_model_id = ?, external_model_id = ?, model_id = ?, updated_at = ? WHERE id = ?')
          .run(targetMode, 'idle', localModelId, externalModelId, opencodeModelId, now, sessionId);
        if (targetMode === 'codex' && accountKey) {
          db.prepare('INSERT OR REPLACE INTO codex_sessions (session_id, account_key, profile_id, thread_id, model_id) VALUES (?, ?, ?, NULL, NULL)')
            .run(sessionId, accountKey, profileId);
        } else {
          db.prepare('UPDATE codex_sessions SET thread_id = NULL WHERE session_id = ?').run(sessionId);
        }
      })();

      const hasMessages = Boolean(
        db.prepare("SELECT 1 FROM agent_messages WHERE agent_session_id = ? AND role IN ('user', 'assistant') LIMIT 1").get(sessionId),
      );
      if (targetMode === 'local') clearSessionHandoff(sessionId);
      else if (hasMessages) markSessionHandoff(sessionId);
    } else if (externalModelId) {
      if (current.external_model_id !== externalModelId) {
        db.prepare('UPDATE agent_sessions SET external_model_id = ?, updated_at = ? WHERE id = ?')
          .run(externalModelId, Date.now(), sessionId);
      }
      void externalManager.getOrCreate(sessionId, req.authUser!.id)?.setModel(externalModelId);
    } else if (opencodeModelId) {
      db.prepare('UPDATE agent_sessions SET model_id = ?, updated_at = ? WHERE id = ?')
        .run(opencodeModelId, Date.now(), sessionId);
      void opencodeManager.getOrCreate(sessionId, req.authUser!.id)?.setModel(opencodeModelId);
    } else if (localModelId && localModels) {
      if (current.local_model_id !== localModelId) {
        db.prepare('UPDATE agent_sessions SET local_model_id = ?, updated_at = ? WHERE id = ?')
          .run(localModelId, Date.now(), sessionId);
      }
      localManager.adoptModel(sessionId, localModelId, localModels);
    }

    const session = db.prepare('SELECT *, (SELECT profile_id FROM codex_sessions WHERE session_id = agent_sessions.id) AS codexProfileId FROM agent_sessions WHERE id = ?').get(sessionId);
    return { session };
  });

  app.post('/api/sessions/:sessionId/fork', { preHandler: requireAnyChatAccess }, async (req, reply) => {
    const { sessionId } = req.params as { sessionId: string };
    const db = getDb();
    const isAdmin = req.authUser!.role === 'admin';
    const source = db
      .prepare(`SELECT id, project_id, user_id, title, mode, local_model_id, external_model_id FROM agent_sessions WHERE id = ?${isAdmin ? '' : ' AND user_id = ?'}`)
      .get(...(isAdmin ? [sessionId] : [sessionId, req.authUser!.id])) as
      | { id: string; project_id: string; user_id: string; title: string; mode: string; local_model_id: string | null; external_model_id: string | null }
      | undefined;

    if (!source) return reply.code(404).send({ error: 'Session not found' });
    if (!canUserAccessProject(req.authUser!, source.project_id)) {
      return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    }
    const sourceProject = getProjectById(source.project_id);
    if (!canUserUseProjectChat(req.authUser!, sourceProject?.root_path)) {
      return reply.code(403).send({ error: 'Access denied: CHAT permission is required for this project' });
    }
    if (getLiveStatus(sessionId, source.mode) === 'running') {
      return reply.code(409).send({ error: 'Wait for the current turn to finish before forking.' });
    }

    let forkedAcpSessionId: string | null = null;
    if (source.mode === 'acp' && source.user_id === req.authUser!.id) {
      forkedAcpSessionId = await acpManager.getOrCreate(sessionId, source.user_id)?.forkAcpSession().catch(() => null) ?? null;
    }

    const newId = crypto.randomUUID();
    const now = Date.now();
    const baseTitle = source.title.replace(/\s*\(fork\)$/i, '').trim() || 'Conversation';
    const forkTitle = `${baseTitle.slice(0, 72)} (fork)`;
    const messages = db
      .prepare('SELECT role, content_json, created_at FROM agent_messages WHERE agent_session_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(sessionId) as Array<{ role: string; content_json: string; created_at: number }>;

    const codexBinding = source.mode === 'codex'
      ? (db.prepare('SELECT account_key, profile_id FROM codex_sessions WHERE session_id = ?').get(sessionId) as
          | { account_key: string; profile_id: string }
          | undefined)
      : undefined;

    db.transaction(() => {
      db.prepare(
        'INSERT INTO agent_sessions (id, project_id, user_id, title, mode, acp_session_id, local_model_id, external_model_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(newId, source.project_id, req.authUser!.id, forkTitle, source.mode, forkedAcpSessionId, source.local_model_id, source.external_model_id, 'idle', now, now);

      const insertMsg = db.prepare(
        'INSERT INTO agent_messages (id, agent_session_id, role, content_json, created_at) VALUES (?, ?, ?, ?, ?)',
      );
      for (const msg of messages) {
        insertMsg.run(crypto.randomUUID(), newId, msg.role, msg.content_json, msg.created_at);
      }

      if (source.mode === 'codex' && codexBinding && resolveProfile(req.authUser!, codexBinding.profile_id)) {
        db.prepare('INSERT OR REPLACE INTO codex_sessions (session_id, account_key, profile_id, thread_id, model_id) VALUES (?, ?, ?, NULL, NULL)')
          .run(newId, codexBinding.account_key, codexBinding.profile_id);
      }
    })();

    const hasConversationTurns = messages.some((m) => m.role === 'user' || m.role === 'assistant');
    if (!forkedAcpSessionId && hasConversationTurns && source.mode !== 'local') {
      markSessionHandoff(newId);
    }

    logAudit(req.authUser!.id, 'session_fork', `${sessionId}->${newId}`, req.ip);
    const created = db
      .prepare(
        `SELECT s.*, (SELECT profile_id FROM codex_sessions WHERE session_id = s.id) AS codexProfileId, u.username AS owner_username, u.role AS owner_role
         FROM agent_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.id = ?`,
      )
      .get(newId);
    return { session: created, nativeFork: Boolean(forkedAcpSessionId) };
  });

  app.delete('/api/sessions/:sessionId', { preHandler: requireAdmin }, async (req, reply) => {
    const { sessionId } = req.params as { sessionId: string };
    const db = getDb();
    const existing = db.prepare('SELECT id, project_id FROM agent_sessions WHERE id = ?').get(sessionId) as { id: string; project_id: string } | undefined;
    if (!existing) return reply.code(404).send({ error: 'Session not found' });
    if (!canUserAccessProject(req.authUser!, existing.project_id)) {
      return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    }

    clearSessionHandoff(sessionId);
    localManager.stopSession(sessionId);
    acpManager.stopSession(sessionId);
    externalManager.stopSession(sessionId);
    opencodeManager.stopSession(sessionId);
    deleteCodexSession(sessionId);
    db.prepare('DELETE FROM agent_sessions WHERE id = ?').run(sessionId);
    return { ok: true };
  });

  app.get('/api/sessions/:sessionId/messages', { preHandler: requireAnyChatAccess }, async (req, reply) => {
    const { sessionId } = req.params as { sessionId: string };
    const db = getDb();
    const isAdmin = req.authUser!.role === 'admin';
    const existing = db
      .prepare(`SELECT id, project_id FROM agent_sessions WHERE id = ?${isAdmin ? '' : ' AND user_id = ?'}`)
      .get(...(isAdmin ? [sessionId] : [sessionId, req.authUser!.id])) as { id: string; project_id: string } | undefined;
    if (!existing) return reply.code(404).send({ error: 'Session not found' });
    if (!canUserAccessProject(req.authUser!, existing.project_id)) {
      return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    }
    const existingProject = getProjectById(existing.project_id);
    if (!canUserUseProjectChat(req.authUser!, existingProject?.root_path)) {
      return reply.code(403).send({ error: 'Access denied: CHAT permission is required for this project' });
    }

    const page = z.object({
      limit: z.string().regex(/^(?:[1-9][0-9]?|100)$/).transform(Number).optional(),
      before: z.string().min(1).max(128).optional(),
    }).safeParse(req.query);
    if (!page.success || (page.data.before && !page.data.limit)) {
      return reply.code(400).send({ error: 'Invalid message pagination.' });
    }
    const { limit, before } = page.data;
    type MessageRow = { id: string; role: string; content_json: string; created_at: number };
    const select = 'SELECT id, role, content_json, created_at FROM agent_messages WHERE agent_session_id = ?';
    let rows: MessageRow[];
    let olderCursor: string | null = null;
    if (limit === undefined) {
      rows = db.prepare(`${select} ORDER BY created_at ASC, rowid ASC`).all(sessionId) as MessageRow[];
    } else {
      const cursor = before ? db.prepare('SELECT created_at, rowid FROM agent_messages WHERE id = ? AND agent_session_id = ?')
        .get(before, sessionId) as { created_at: number; rowid: number } | undefined : undefined;
      if (before && !cursor) return reply.code(400).send({ error: 'Invalid message cursor.' });
      // rowid preserves insertion order for messages written in the same millisecond.
      const order = 'ORDER BY created_at DESC, rowid DESC LIMIT ?';
      rows = (cursor
        ? db.prepare(`${select} AND created_at <= ? AND (created_at, rowid) < (?, ?) ${order}`)
          .all(sessionId, cursor.created_at, cursor.created_at, cursor.rowid, limit + 1)
        : db.prepare(`${select} ${order}`).all(sessionId, limit + 1)) as MessageRow[];
      if (rows.length > limit) {
        rows.pop();
        olderCursor = rows[rows.length - 1].id;
      }
      rows.reverse();
    }

    const checkpointByMsg = new Map(
      listSessionCheckpoints(sessionId).map((cp) => [
        cp.messageId,
        { id: cp.id, turnIndex: cp.turnIndex, hasCodeSnapshot: cp.hasCodeSnapshot },
      ]),
    );

    const messages = rows.map((r) => {
      let content: Record<string, unknown> = {};
      try {
        content = JSON.parse(r.content_json) as Record<string, unknown>;
      } catch {
        content = { text: r.content_json };
      }
      const checkpoint = checkpointByMsg.get(r.id);
      return {
        id: r.id,
        role: r.role,
        content,
        createdAt: r.created_at,
        ...(checkpoint ? { checkpoint } : {}),
      };
    });

    const contextUsage = computeContextUsage(sessionId);
    reply.header('Cache-Control', 'no-store');
    return limit === undefined ? { messages, contextUsage } : { messages, olderCursor, contextUsage };
  });

  app.post('/api/sessions/:sessionId/compact', { preHandler: requireAnyChatAccess }, async (req, reply) => {
    const { sessionId } = req.params as { sessionId: string };
    const session = getDb()
      .prepare('SELECT id, project_id, user_id FROM agent_sessions WHERE id = ? AND user_id = ?')
      .get(sessionId, req.authUser!.id) as { id: string; project_id: string; user_id: string } | undefined;
    if (!session) return reply.code(404).send({ error: 'Session not found' });
    if (!canUserAccessProject(req.authUser!, session.project_id)) {
      return reply.code(403).send({ error: 'Access denied' });
    }
    const parsed = z.object({
      instructions: z.string().max(1000).optional(),
      auto: z.boolean().optional(),
    }).safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid compact payload' });
    try {
      const result = await compactSession({
        sessionId,
        user: req.authUser!,
        instructions: parsed.data.instructions,
        auto: parsed.data.auto,
      });
      logAudit(req.authUser!.id, 'session_compact', 'agent_session', sessionId);
      return result;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Failed to compact session' });
    }
  });

  app.post('/api/sessions/:sessionId/btw', { preHandler: requireAnyChatAccess }, async (req, reply) => {
    const { sessionId } = req.params as { sessionId: string };
    const session = getDb()
      .prepare('SELECT id, project_id FROM agent_sessions WHERE id = ? AND user_id = ?')
      .get(sessionId, req.authUser!.id) as { id: string; project_id: string } | undefined;
    if (!session) return reply.code(404).send({ error: 'Session not found' });
    if (!canUserAccessProject(req.authUser!, session.project_id)) {
      return reply.code(403).send({ error: 'Access denied' });
    }
    const parsed = z.object({ question: z.string().trim().min(1).max(4000) }).safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Enter a side question.' });
    try {
      return await askSideQuestion({
        sessionId,
        user: req.authUser!,
        question: parsed.data.question,
      });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Failed to answer side question' });
    }
  });

  app.post('/api/sessions/:sessionId/learn', { preHandler: requireAnyChatAccess }, async (req, reply) => {
    const { sessionId } = req.params as { sessionId: string };
    const session = getDb()
      .prepare(
        `SELECT s.id, s.project_id, p.root_path
         FROM agent_sessions s JOIN projects p ON p.id = s.project_id
         WHERE s.id = ? AND s.user_id = ?`,
      )
      .get(sessionId, req.authUser!.id) as { id: string; project_id: string; root_path: string } | undefined;
    if (!session) return reply.code(404).send({ error: 'Session not found' });
    if (!canUserAccessProject(req.authUser!, session.project_id)) {
      return reply.code(403).send({ error: 'Access denied' });
    }
    if (isRestScriptsWorkspace(session.root_path)) {
      return reply.code(403).send({ error: '/learn is disabled for REST Scripts internal workspace' });
    }
    const parsed = z.discriminatedUnion('action', [
      z.object({
        action: z.literal('extract'),
        focus: z.string().max(500).optional(),
        targetFile: z.enum(ALLOWED_INIT_TARGETS).optional(),
      }),
      z.object({
        action: z.literal('save'),
        targetFile: z.enum(ALLOWED_INIT_TARGETS),
        content: z.string().min(1).max(16_000),
      }),
    ]).safeParse(req.body ?? { action: 'extract' });
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid /learn payload' });
    try {
      if (parsed.data.action === 'extract') {
        return await extractSessionLesson({
          sessionId,
          user: req.authUser!,
          focus: parsed.data.focus,
          targetFile: parsed.data.targetFile,
        });
      }
      const saved = saveSessionLesson({
        projectRoot: session.root_path,
        targetFile: parsed.data.targetFile,
        content: parsed.data.content,
      });
      logAudit(req.authUser!.id, 'session_learn_save', 'project', session.project_id);
      return saved;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Failed to process /learn' });
    }
  });

  app.get('/api/sessions/:sessionId/checkpoints', { preHandler: requireAnyChatAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    const session = getDb()
      .prepare('SELECT id, project_id FROM agent_sessions WHERE id = ? AND user_id = ?')
      .get(sessionId, req.authUser!.id) as { id: string; project_id: string } | undefined;
    if (!session) return reply.code(404).send({ error: 'Session not found' });
    if (!canUserAccessProject(req.authUser!, session.project_id)) {
      return reply.code(403).send({ error: 'Access denied' });
    }
    return { checkpoints: listSessionCheckpoints(sessionId) };
  });

  app.post('/api/sessions/:sessionId/rewind', { preHandler: requireAnyChatAccess }, async (req, reply) => {
    const { sessionId } = req.params as { sessionId: string };
    const session = getDb()
      .prepare(
        `SELECT s.id, s.project_id, p.root_path
         FROM agent_sessions s JOIN projects p ON p.id = s.project_id
         WHERE s.id = ? AND s.user_id = ?`,
      )
      .get(sessionId, req.authUser!.id) as { id: string; project_id: string; root_path: string } | undefined;
    if (!session) return reply.code(404).send({ error: 'Session not found' });
    if (!canUserAccessProject(req.authUser!, session.project_id)) {
      return reply.code(403).send({ error: 'Access denied' });
    }
    const parsed = z.object({
      checkpointId: z.string().min(1),
      restoreFiles: z.boolean().default(false),
    }).safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid rewind payload' });
    try {
      const result = rewindSessionToCheckpoint({
        sessionId,
        checkpointId: parsed.data.checkpointId,
        projectRoot: session.root_path,
        restoreFiles: parsed.data.restoreFiles,
      });
      logAudit(req.authUser!.id, 'session_rewind', 'agent_session', sessionId);
      return {
        ...result,
        contextUsage: computeContextUsage(sessionId),
      };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Failed to rewind session' });
    }
  });

  app.post('/api/projects/:id/init-guide', { preHandler: requireChatAccess }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!canUserAccessProject(req.authUser!, id)) {
      return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    }
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    if (isRestScriptsWorkspace(project.root_path)) {
      return reply.code(403).send({ error: '/init is disabled for REST Scripts internal workspace' });
    }
    const parsed = z.discriminatedUnion('action', [
      z.object({
        action: z.literal('scan'),
        targetFile: z.enum(ALLOWED_INIT_TARGETS).optional(),
      }),
      z.object({
        action: z.literal('write'),
        targetFile: z.enum(ALLOWED_INIT_TARGETS),
        content: z.string().min(1).max(64_000),
      }),
    ]).safeParse(req.body ?? { action: 'scan' });
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid init-guide payload' });

    try {
      if (parsed.data.action === 'scan') {
        return scanProjectForInit(project.root_path, parsed.data.targetFile ?? 'AGENTS.md');
      }
      const written = writeInitGuide(project.root_path, parsed.data.targetFile, parsed.data.content);
      logAudit(req.authUser!.id, 'project_init_guide', 'project', id);
      return written;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Failed to initialize project guide' });
    }
  });

  app.get('/api/projects/:projectId/terminals', { preHandler: requireChatAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { projectId } = req.params as { projectId: string };
    if (!canUserAccessProject(req.authUser!, projectId)) {
      return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    }
    if (!getProjectById(projectId)) return reply.code(404).send({ error: 'Project not found' });
    return { terminals: ptyManager.list(req.authUser!.id, projectId) };
  });

  app.delete('/api/projects/:projectId/terminals/:terminalId', { preHandler: requireChatAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { projectId, terminalId } = req.params as { projectId: string; terminalId: string };
    if (!canUserAccessProject(req.authUser!, projectId)) {
      return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    }
    if (!getProjectById(projectId)) return reply.code(404).send({ error: 'Project not found' });
    if (!isValidTerminalId(terminalId)) return reply.code(400).send({ error: 'Invalid terminal ID' });
    ptyManager.kill(req.authUser!.id, projectId, terminalId);
    return { ok: true };
  });

  const TERMINAL_HISTORY_LIMIT = 30;
  const TerminalHistoryBodySchema = z.object({
    scope: z.string().trim().min(3).max(160),
    command: z.string().min(1).max(1024),
  });

  function validateTerminalHistoryScope(scope: string, user: AuthUser, reply: { code: (n: number) => { send: (body: unknown) => unknown } }): boolean {
    if (scope.startsWith('project:')) {
      const projectId = scope.slice('project:'.length);
      if (!projectId || !canUserAccessProject(user, projectId)) {
        reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
        return false;
      }
      return true;
    }
    if (scope.startsWith('ssh:')) {
      const serverId = scope.slice('ssh:'.length);
      if (!serverId) {
        reply.code(400).send({ error: 'Invalid SSH scope' });
        return false;
      }
      return true;
    }
    reply.code(400).send({ error: 'Invalid terminal history scope' });
    return false;
  }

  function listTerminalHistory(userId: string, scopeKey: string) {
    return getDb()
      .prepare(
        `SELECT id, command, created_at AS createdAt
         FROM terminal_command_history
         WHERE user_id = ? AND scope_key = ?
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(userId, scopeKey, TERMINAL_HISTORY_LIMIT) as Array<{ id: number; command: string; createdAt: number }>;
  }

  app.get('/api/terminal/history', { preHandler: requireAuth }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { scope = '' } = req.query as { scope?: string };
    const trimmed = scope.trim();
    if (!validateTerminalHistoryScope(trimmed, req.authUser!, reply)) return;
    return { commands: listTerminalHistory(req.authUser!.id, trimmed) };
  });

  app.post('/api/terminal/history', { preHandler: requireAuth, bodyLimit: 4096 }, async (req, reply) => {
    const parsed = TerminalHistoryBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid command history payload' });
    const { scope } = parsed.data;
    if (!validateTerminalHistoryScope(scope, req.authUser!, reply)) return;
    const command = parsed.data.command.replace(/[\r\n\0]/g, '').trim();
    if (command.length < 2) return { commands: listTerminalHistory(req.authUser!.id, scope) };

    const db = getDb();
    db.transaction(() => {
      db.prepare('DELETE FROM terminal_command_history WHERE user_id = ? AND scope_key = ? AND command = ?')
        .run(req.authUser!.id, scope, command);
      db.prepare(
        'INSERT INTO terminal_command_history (user_id, scope_key, command, created_at) VALUES (?, ?, ?, ?)',
      ).run(req.authUser!.id, scope, command, Date.now());
      db.prepare(
        `DELETE FROM terminal_command_history
         WHERE user_id = ? AND scope_key = ? AND id NOT IN (
           SELECT id FROM terminal_command_history
           WHERE user_id = ? AND scope_key = ?
           ORDER BY id DESC
           LIMIT ?
         )`,
      ).run(req.authUser!.id, scope, req.authUser!.id, scope, TERMINAL_HISTORY_LIMIT);
    })();

    return { commands: listTerminalHistory(req.authUser!.id, scope) };
  });

  app.delete('/api/terminal/history', { preHandler: requireAuth }, async (req, reply) => {
    const { scope = '' } = req.query as { scope?: string };
    const trimmed = scope.trim();
    if (!validateTerminalHistoryScope(trimmed, req.authUser!, reply)) return;
    getDb()
      .prepare('DELETE FROM terminal_command_history WHERE user_id = ? AND scope_key = ?')
      .run(req.authUser!.id, trimmed);
    return { ok: true };
  });
}
