import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { canAccessCodex, requireAuth } from '../auth/session.js';
import { getProjectById } from '../projects/routes.js';
import { canUserAccessProject } from '../projects/access.js';
import { acpManager } from './acp-bridge.js';
import { connectedKey, deleteCodexSession, getCodexLiveStatus } from '../codex/provider.js';
import { deriveSessionTitle, isDefaultSessionTitle } from './session-title.js';
import { clearSessionHandoff, markSessionHandoff } from './session-handoff.js';
import { getProjectAgyProfileId } from './agy-profiles.js';

const SwitchProviderSchema = z.object({
  mode: z.enum(['acp', 'codex']),
});

const CreateSessionSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  mode: z.enum(['acp', 'headless', 'codex']).default('acp'),
});

export async function registerAgentRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/agy/models', { preHandler: requireAuth }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const query = z.object({ projectId: z.string().min(1).optional() }).safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: 'Invalid project ID' });
    const { projectId } = query.data;
    if (projectId && !canUserAccessProject(req.authUser!, projectId)) return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    if (projectId && !getProjectById(projectId)) return reply.code(404).send({ error: 'Project not found' });
    const profileId = getProjectAgyProfileId(req.authUser!.id, projectId);
    return { models: acpManager.getCachedModels(profileId) };
  });

  app.get('/api/projects/:id/sessions', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    if (!canUserAccessProject(req.authUser!, id)) return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });

    const db = getDb();
    const rows = db
      .prepare(
        `SELECT s.id, s.project_id, s.title, s.mode, s.status, s.created_at, s.updated_at,
                EXISTS (SELECT 1 FROM agent_messages m WHERE m.agent_session_id = s.id) AS has_messages
         FROM agent_sessions s
         WHERE s.project_id = ? AND s.user_id = ?
         ORDER BY s.updated_at DESC`,
      )
      .all(id, req.authUser!.id) as Array<{
        id: string;
        project_id: string;
        title: string;
        mode: string;
        status: string;
        created_at: number;
        updated_at: number;
        has_messages: number;
      }>;
    const sessions = rows
      .map(({ has_messages, ...s }) => {
        const liveStatus = s.mode === 'codex'
          ? getCodexLiveStatus(s.id)
          : acpManager.getLiveStatus(s.id);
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
        return { ...s, title, status, has_messages };
      })
      .filter((s) => s.has_messages || s.status === 'running')
      .map(({ has_messages: _hm, ...s }) => s);
    return { sessions };
  });

  app.post('/api/projects/:id/sessions', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    if (!canUserAccessProject(req.authUser!, id)) return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });

    const parsed = CreateSessionSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid session payload' });

    const db = getDb();
    const now = Date.now();
    const sessionId = crypto.randomUUID();
    const title = parsed.data.title || `Session ${new Date(now).toISOString().slice(11, 16)}`;

    let accountKey: string | null = null;
    if (parsed.data.mode === 'codex') {
      if (!canAccessCodex(req.authUser!)) return reply.code(403).send({ error: 'Codex requires the configured CODEX_OWNER admin account.' });
      accountKey = await connectedKey().catch(() => null);
      if (!accountKey) return reply.code(409).send({ error: 'Connect ChatGPT in Settings before starting a Codex conversation.' });
    }
    db.transaction(() => {
      db.prepare('INSERT INTO agent_sessions (id, project_id, user_id, title, mode, status, acp_session_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)')
        .run(sessionId, id, req.authUser!.id, title, parsed.data.mode, 'idle', now, now);
      if (accountKey) db.prepare('INSERT INTO codex_sessions (session_id, account_key) VALUES (?, ?)').run(sessionId, accountKey);
    })();

    const session = db.prepare('SELECT * FROM agent_sessions WHERE id = ?').get(sessionId);
    return { session };
  });

  app.get('/api/sessions/:sessionId', { preHandler: requireAuth }, async (req, reply) => {
    const { sessionId } = req.params as { sessionId: string };
    const db = getDb();
    const session = db
      .prepare('SELECT * FROM agent_sessions WHERE id = ? AND user_id = ?')
      .get(sessionId, req.authUser!.id) as { project_id: string } | undefined;
    if (!session) return reply.code(404).send({ error: 'Session not found' });
    if (!canUserAccessProject(req.authUser!, session.project_id)) {
      return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    }
    return { session };
  });

  app.post('/api/sessions/:sessionId/provider', { preHandler: requireAuth }, async (req, reply) => {
    const { sessionId } = req.params as { sessionId: string };
    const parsed = SwitchProviderSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid provider mode' });

    const db = getDb();
    const existing = db
      .prepare('SELECT id, mode, project_id FROM agent_sessions WHERE id = ? AND user_id = ?')
      .get(sessionId, req.authUser!.id) as { id: string; mode: string; project_id: string } | undefined;
    if (!existing) return reply.code(404).send({ error: 'Session not found' });
    if (!canUserAccessProject(req.authUser!, existing.project_id)) {
      return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    }

    const liveStatus = existing.mode === 'codex'
      ? getCodexLiveStatus(sessionId)
      : acpManager.getLiveStatus(sessionId);
    if (liveStatus === 'running') {
      return reply.code(409).send({ error: 'Wait for the current turn to finish before switching providers.' });
    }

    const targetMode = parsed.data.mode;
    if (existing.mode !== targetMode) {
      let accountKey: string | null = null;
      if (targetMode === 'codex') {
        if (!canAccessCodex(req.authUser!)) return reply.code(403).send({ error: 'Codex requires the configured CODEX_OWNER admin account.' });
        accountKey = await connectedKey().catch(() => null);
        if (!accountKey) return reply.code(409).send({ error: 'Connect ChatGPT in Settings before switching to Codex.' });
      }

      acpManager.stopSession(sessionId);
      deleteCodexSession(sessionId);

      const now = Date.now();
      db.transaction(() => {
        db.prepare('UPDATE agent_sessions SET mode = ?, status = ?, acp_session_id = NULL, updated_at = ? WHERE id = ?')
          .run(targetMode, 'idle', now, sessionId);
        if (targetMode === 'codex' && accountKey) {
          db.prepare('INSERT OR REPLACE INTO codex_sessions (session_id, account_key, thread_id, model_id) VALUES (?, ?, NULL, NULL)')
            .run(sessionId, accountKey);
        } else {
          db.prepare('UPDATE codex_sessions SET thread_id = NULL WHERE session_id = ?').run(sessionId);
        }
      })();

      const hasMessages = Boolean(
        db.prepare("SELECT 1 FROM agent_messages WHERE agent_session_id = ? AND role IN ('user', 'assistant') LIMIT 1").get(sessionId),
      );
      if (hasMessages) markSessionHandoff(sessionId);
    }

    const session = db.prepare('SELECT * FROM agent_sessions WHERE id = ?').get(sessionId);
    return { session };
  });

  app.delete('/api/sessions/:sessionId', { preHandler: requireAuth }, async (req, reply) => {
    const { sessionId } = req.params as { sessionId: string };
    const db = getDb();
    const existing = db.prepare('SELECT id, project_id FROM agent_sessions WHERE id = ? AND user_id = ?').get(sessionId, req.authUser!.id) as { id: string; project_id: string } | undefined;
    if (!existing) return reply.code(404).send({ error: 'Session not found' });
    if (!canUserAccessProject(req.authUser!, existing.project_id)) {
      return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    }

    clearSessionHandoff(sessionId);
    acpManager.stopSession(sessionId);
    deleteCodexSession(sessionId);
    db.prepare('DELETE FROM agent_sessions WHERE id = ?').run(sessionId);
    return { ok: true };
  });

  app.get('/api/sessions/:sessionId/messages', { preHandler: requireAuth }, async (req, reply) => {
    const { sessionId } = req.params as { sessionId: string };
    const db = getDb();
    const existing = db.prepare('SELECT id, project_id FROM agent_sessions WHERE id = ? AND user_id = ?').get(sessionId, req.authUser!.id) as { id: string; project_id: string } | undefined;
    if (!existing) return reply.code(404).send({ error: 'Session not found' });
    if (!canUserAccessProject(req.authUser!, existing.project_id)) {
      return reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    }

    const rows = db
      .prepare(
        'SELECT id, role, content_json, created_at FROM agent_messages WHERE agent_session_id = ? ORDER BY created_at ASC',
      )
      .all(sessionId) as Array<{ id: string; role: string; content_json: string; created_at: number }>;

    const messages = rows.map((r) => {
      let content: Record<string, unknown> = {};
      try {
        content = JSON.parse(r.content_json) as Record<string, unknown>;
      } catch {
        content = { text: r.content_json };
      }
      return { id: r.id, role: r.role, content, createdAt: r.created_at };
    });

    return { messages };
  });
}
