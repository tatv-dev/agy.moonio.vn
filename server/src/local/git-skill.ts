import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { authenticateSessionToken, logAudit, requireAuth, SESSION_COOKIE_NAME } from '../auth/session.js';
import { getDb } from '../db/index.js';
import { canUserAccessProject } from '../projects/access.js';
import { assertPathInAllowedRoots } from '../projects/fs-safe.js';
import { generateLocalText, listLocalModels, LocalInferenceError } from './inference.js';
import {
  commitGitSkill, GitSkillError, inspectGitSkill, matchesGitSkill, pushGitSkill, stagedGitSkillSummary,
  validateGitSkillSubject, type GitSkillSnapshot,
} from './git-skill-repo.js';

const base = '/api/sessions/:sessionId/local-skills/commit-push';
const previewBody = z.object({ modelId: z.string().trim().min(1).max(128).optional() }).strict();
const confirmBody = z.object({ previewId: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const previewTTL = 5 * 60_000;
const maxPreviews = 256;
type Request = FastifyRequest<{ Params: { sessionId: string } }>;

type Project = { id: string; name: string; root: string };
type Preview = {
  userId: string; sessionId: string; project: Project; snapshot: GitSkillSnapshot; message: string; expiresAt: number;
};

function projectForRequest(req: Request): Project {
  const user = authenticateSessionToken(req.cookies[SESSION_COOKIE_NAME]);
  if (!user || user.id !== req.authUser?.id) throw new GitSkillError('Authentication required.', 401);
  const row = getDb().prepare(`
    SELECT p.id, p.name, p.root_path FROM agent_sessions s JOIN projects p ON p.id = s.project_id
    WHERE s.id = ? AND s.user_id = ?
  `).get(req.params.sessionId, user.id) as { id: string; name: string; root_path: string } | undefined;
  if (!row) throw new GitSkillError('Session not found.', 404);
  if (!canUserAccessProject(user, row.id, row.root_path)) throw new GitSkillError('Access denied for this project.', 403);
  try {
    const root = assertPathInAllowedRoots(row.root_path);
    if (!fs.statSync(root).isDirectory()) throw new Error();
    return { id: row.id, name: row.name, root };
  } catch {
    throw new GitSkillError('The registered project directory is unavailable or not allowed.', 403);
  }
}

function assertSameProject(req: Request, expected: Project): void {
  const current = projectForRequest(req);
  if (current.id !== expected.id || path.relative(current.root, expected.root) !== '') {
    throw new GitSkillError('The session project changed. Create a new preview.');
  }
}

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof GitSkillError) return reply.code(err.statusCode).send({ error: err.message });
  if (err instanceof LocalInferenceError) {
    const code = err.statusCode >= 400 && err.statusCode <= 599 ? err.statusCode : 502;
    return reply.code(code).send({ error: 'Local commit subject generation failed.' });
  }
  return reply.code(500).send({ error: 'The local commit and push skill could not complete.' });
}

export function registerLocalGitSkillRoutes(app: FastifyInstance): void {
  const previews = new Map<string, Preview>();
  const projectLocks = new Set<string>();

  async function withProjectLock<T>(root: string, run: () => Promise<T>): Promise<T> {
    const key = process.platform === 'win32' ? root.toLowerCase() : root;
    if (projectLocks.has(key)) throw new GitSkillError('A commit and push operation is already in progress for this project.');
    projectLocks.add(key);
    try { return await run(); }
    finally { projectLocks.delete(key); }
  }

  app.post<{ Params: { sessionId: string } }>(`${base}/preview`, { preHandler: requireAuth }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = previewBody.safeParse(req.body === undefined ? {} : req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid preview payload.' });
    const userId = req.authUser!.id;
    const { sessionId } = req.params;
    try {
      const project = projectForRequest(req);
      const { snapshot, summary } = await withProjectLock(project.root, async () => {
        const snapshot = await inspectGitSkill(project.root);
        return { snapshot, summary: await stagedGitSkillSummary(project.root, snapshot) };
      });
      const modelId = parsed.data.modelId ?? (await listLocalModels())[0]?.id;
      if (!modelId) throw new GitSkillError('No local model is available.', 503);
      const message = validateGitSkillSubject(await generateLocalText(modelId, [
        'Write one plain-text Git commit subject, at most 72 characters. Use imperative mood.',
        'Return only the subject: no quotes, Markdown, commentary, or invented details.',
        `Staged change counts: ${JSON.stringify(summary)}`,
      ].join('\n'), { maxTokens: 48 }));

      return await withProjectLock(project.root, async () => {
        if (!matchesGitSkill(snapshot, await inspectGitSkill(project.root))) {
          throw new GitSkillError('Git state changed while generating the subject. Create a new preview.');
        }
        assertSameProject(req, project);
        const now = Date.now();
        for (const [id, entry] of previews) if (entry.expiresAt <= now) previews.delete(id);
        if (previews.size >= maxPreviews) throw new GitSkillError('Too many active previews. Try again shortly.', 429);
        const previewId = randomBytes(32).toString('hex');
        previews.set(previewId, { userId, sessionId, project, snapshot, message, expiresAt: now + previewTTL });
        logAudit(userId, 'local_git.preview', project.id, req.ip);
        return { previewId, projectName: project.name, branch: snapshot.branch, upstream: snapshot.upstream, stagedCount: summary.stagedCount, message };
      });
    } catch (err) { return fail(reply, err); }
  });

  app.post<{ Params: { sessionId: string } }>(`${base}/confirm`, { preHandler: requireAuth }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = confirmBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid confirmation payload.' });
    const { previewId } = parsed.data;
    const userId = req.authUser!.id;
    const preview = previews.get(previewId);
    if (!preview || preview.userId !== userId || preview.sessionId !== req.params.sessionId || preview.expiresAt <= Date.now()) {
      return reply.code(409).send({ error: 'Preview is invalid or expired. Create a new preview.' });
    }
    // Consume synchronously before I/O, including rejected attempts by the preview's owner.
    previews.delete(previewId);
    const { project, snapshot, message } = preview;
    const audit = (action: string) => logAudit(userId, action, project.id, req.ip);
    try {
      assertSameProject(req, project);
      return await withProjectLock(project.root, async () => {
        const commit = await commitGitSkill(project.root, snapshot, message, () => {
          assertSameProject(req, project);
          if (preview.expiresAt <= Date.now()) throw new GitSkillError('Preview expired. Create a new preview.');
        });
        audit('local_git.commit');
        try {
          await pushGitSkill(project.root, snapshot, commit, () => assertSameProject(req, project));
          audit('local_git.push');
          return { committed: true, pushed: true, message: 'Committed and pushed.' };
        } catch {
          audit('local_git.push_failed');
          return { committed: true, pushed: false, message: 'The commit was created locally, but the push could not be verified. Check the upstream before retrying.' };
        }
      });
    } catch (err) {
      audit('local_git.confirm_failed');
      return fail(reply, err);
    }
  });
}
