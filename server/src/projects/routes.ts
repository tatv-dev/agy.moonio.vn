import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { browseProjectHome } from './home-browser.js';
import { logAudit, requireAdmin, requireAuth } from '../auth/session.js';
import {
  assertPathInAllowedRoots,
  assertPathInProject,
  getAllowedRoots,
  PathAccessError,
  toProjectRelative,
} from './fs-safe.js';
import {
  checkoutBranch,
  commitChanges,
  discardFiles,
  getGitBranches,
  getGitDiff,
  getGitLog,
  getGitStatus,
  pullRepo,
  pushRepo,
  stageFiles,
  unstageFiles,
} from './git.js';

const AddRootSchema = z.object({
  label: z.string().trim().min(1).max(64).optional(),
  path: z.string().trim().min(1).max(512),
});

const CreateProjectSchema = z.object({
  name: z.string().trim().min(1).max(80),
  rootPath: z.string().trim().min(1).max(512),
  description: z.string().max(256).optional().default(''),
});

const WriteFileSchema = z.object({
  path: z.string().trim().min(1).max(1024),
  content: z.string(),
});

const CreateEntrySchema = z.object({
  path: z.string().trim().min(1).max(1024),
  type: z.enum(['file', 'dir']),
});

const RenameEntrySchema = z.object({
  fromPath: z.string().trim().min(1).max(1024),
  toPath: z.string().trim().min(1).max(1024),
});

const MAX_READ_BYTES = 2 * 1024 * 1024; // 2 MB
const IGNORED_DIRS = new Set(['node_modules', '.git', '.next', 'dist', '__pycache__']);

function handlePathError(err: unknown, reply: FastifyReply) {
  if (err instanceof PathAccessError) {
    return reply.code(err.statusCode).send({ error: err.message });
  }
  const msg = err instanceof Error ? err.message : 'Internal error';
  return reply.code(400).send({ error: msg });
}

export function getProjectById(projectId: string): { id: string; name: string; root_path: string } | null {
  const db = getDb();
  const row = db
    .prepare('SELECT id, name, root_path FROM projects WHERE id = ?')
    .get(projectId) as { id: string; name: string; root_path: string } | undefined;
  return row ?? null;
}

export async function registerProjectRoutes(app: FastifyInstance): Promise<void> {
  // --- Partition Roots (Workspace Jail) ---
  app.get('/api/roots', { preHandler: requireAuth }, async () => {
    return { roots: getAllowedRoots() };
  });

  app.post('/api/roots', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = AddRootSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid root path payload' });
    }
    const rawPath = path.resolve(parsed.data.path);
    if (!fs.existsSync(rawPath) || !fs.statSync(rawPath).isDirectory()) {
      return reply.code(400).send({ error: 'Directory does not exist on server' });
    }
    const realPath = fs.realpathSync(rawPath);
    const label = parsed.data.label || path.basename(realPath) || realPath;
    const db = getDb();
    const id = crypto.randomUUID();
    try {
      db.prepare('INSERT INTO allowed_roots (id, label, path, created_at) VALUES (?, ?, ?, ?)').run(
        id,
        label,
        realPath,
        Date.now(),
      );
    } catch {
      return reply.code(409).send({ error: 'Partition root already exists' });
    }
    logAudit(req.authUser!.id, 'roots.add', realPath, req.ip);
    return { roots: getAllowedRoots() };
  });

  app.delete('/api/roots/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const db = getDb();
    const existing = db.prepare('SELECT path FROM allowed_roots WHERE id = ?').get(id) as
      | { path: string }
      | undefined;
    if (!existing) {
      return reply.code(404).send({ error: 'Partition root not found' });
    }
    db.prepare('DELETE FROM allowed_roots WHERE id = ?').run(id);
    logAudit(req.authUser!.id, 'roots.remove', existing.path, req.ip);
    return { roots: getAllowedRoots() };
  });

  app.get('/api/roots/browse', { preHandler: requireAuth }, async (req, reply) => {
    const { path: targetPath } = req.query as { path?: string };
    if (!targetPath) {
      return {
        currentPath: null,
        entries: getAllowedRoots()
          .filter((r) => r.exists)
          .map((r) => ({ name: r.label, path: r.path, isDir: true })),
      };
    }

    try {
      const resolved = assertPathInAllowedRoots(targetPath);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        return reply.code(404).send({ error: 'Directory not found' });
      }
      const dirents = fs.readdirSync(resolved, { withFileTypes: true });
      const entries = dirents
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((d) => ({
          name: d.name,
          path: path.join(resolved, d.name),
          isDir: true,
        }));
      return { currentPath: resolved, entries };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  // --- Projects ---
  app.get('/api/projects/browse', { preHandler: requireAuth }, async (req, reply) => {
    const query = z.object({ path: z.string().min(1).max(1024).optional() }).safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: 'Invalid folder path' });
    try {
      return browseProjectHome(query.data.path);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });
  app.get('/api/projects', { preHandler: requireAuth }, async () => {
    const db = getDb();
    const projects = db
      .prepare(
        'SELECT id, name, root_path, description, default_model, last_opened_at, created_at FROM projects ORDER BY COALESCE(last_opened_at, created_at) DESC',
      )
      .all();
    return { projects };
  });

  app.post('/api/projects', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = CreateProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid project payload' });
    }
    try {
      const resolved = assertPathInAllowedRoots(parsed.data.rootPath);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        return reply.code(400).send({ error: 'Project directory does not exist' });
      }
      const db = getDb();
      const now = Date.now();
      const id = crypto.randomUUID();
      db.prepare(
        'INSERT INTO projects (id, name, root_path, description, default_model, last_opened_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(id, parsed.data.name, resolved, parsed.data.description, 'default', now, now);

      logAudit(req.authUser!.id, 'projects.create', resolved, req.ip);
      const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
      return { project };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.delete('/api/projects/:id', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    const db = getDb();
    db.prepare('DELETE FROM projects WHERE id = ?').run(id);
    logAudit(req.authUser!.id, 'projects.delete', project.root_path, req.ip);
    return { ok: true };
  });

  // --- Files ---
  app.get('/api/projects/:id/tree', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { path: subPath = '', showHidden = 'false' } = req.query as {
      path?: string;
      showHidden?: string;
    };
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });

    try {
      const targetDir = assertPathInProject(project.root_path, subPath || '.');
      if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
        return reply.code(404).send({ error: 'Directory not found' });
      }

      const includeHidden = showHidden === 'true';
      const dirents = fs.readdirSync(targetDir, { withFileTypes: true });
      const entries = dirents
        .filter((d) => {
          if (!includeHidden && IGNORED_DIRS.has(d.name)) return false;
          if (!includeHidden && d.name.startsWith('.') && d.name !== '.env.example') return false;
          return true;
        })
        .map((d) => {
          const full = path.join(targetDir, d.name);
          const isDir = d.isDirectory();
          let size = 0;
          if (!isDir) {
            try {
              size = fs.statSync(full).size;
            } catch {
              size = 0;
            }
          }
          return {
            name: d.name,
            path: toProjectRelative(project.root_path, full),
            isDir,
            size,
          };
        })
        .sort((a, b) => {
          if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
          return a.name.localeCompare(b.name);
        });

      return {
        path: toProjectRelative(project.root_path, targetDir),
        entries,
      };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.get('/api/projects/:id/file', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { path: filePath } = req.query as { path?: string };
    if (!filePath) return reply.code(400).send({ error: 'File path is required' });

    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });

    try {
      const abs = assertPathInProject(project.root_path, filePath);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        return reply.code(404).send({ error: 'File not found' });
      }
      const stat = fs.statSync(abs);
      if (stat.size > MAX_READ_BYTES) {
        return reply.code(413).send({ error: 'File exceeds 2MB editor limit' });
      }
      const buf = fs.readFileSync(abs);
      // Simple binary check (null byte in first 4KB)
      const sample = buf.subarray(0, Math.min(buf.length, 4096));
      if (sample.includes(0)) {
        return reply.code(415).send({ error: 'Binary file cannot be opened in text editor' });
      }
      return {
        path: toProjectRelative(project.root_path, abs),
        content: buf.toString('utf8'),
        size: stat.size,
      };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.put('/api/projects/:id/file', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = WriteFileSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid file payload' });

    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });

    try {
      const abs = assertPathInProject(project.root_path, parsed.data.path);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, parsed.data.content, 'utf8');
      return { ok: true, path: toProjectRelative(project.root_path, abs) };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.post('/api/projects/:id/file', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = CreateEntrySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid create entry payload' });

    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });

    try {
      const abs = assertPathInProject(project.root_path, parsed.data.path);
      if (fs.existsSync(abs)) {
        return reply.code(409).send({ error: 'Target already exists' });
      }
      if (parsed.data.type === 'dir') {
        fs.mkdirSync(abs, { recursive: true });
      } else {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, '', 'utf8');
      }
      return { ok: true, path: toProjectRelative(project.root_path, abs) };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.post('/api/projects/:id/rename', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = RenameEntrySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid rename payload' });

    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });

    try {
      const fromAbs = assertPathInProject(project.root_path, parsed.data.fromPath);
      const toAbs = assertPathInProject(project.root_path, parsed.data.toPath);
      if (!fs.existsSync(fromAbs)) return reply.code(404).send({ error: 'Source not found' });
      if (fs.existsSync(toAbs)) return reply.code(409).send({ error: 'Destination already exists' });
      fs.mkdirSync(path.dirname(toAbs), { recursive: true });
      fs.renameSync(fromAbs, toAbs);
      return { ok: true, path: toProjectRelative(project.root_path, toAbs) };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.delete('/api/projects/:id/file', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { path: targetPath } = req.query as { path?: string };
    if (!targetPath) return reply.code(400).send({ error: 'Path is required' });

    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });

    try {
      const abs = assertPathInProject(project.root_path, targetPath);
      if (abs === fs.realpathSync(project.root_path)) {
        return reply.code(403).send({ error: 'Cannot delete project root directory' });
      }
      if (!fs.existsSync(abs)) return reply.code(404).send({ error: 'Target not found' });
      fs.rmSync(abs, { recursive: true, force: false });
      return { ok: true };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  // --- Git ---
  app.get('/api/projects/:id/git/status', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    try {
      const root = assertPathInAllowedRoots(project.root_path);
      return await getGitStatus(root);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.get('/api/projects/:id/git/branches', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    try {
      const root = assertPathInAllowedRoots(project.root_path);
      return await getGitBranches(root);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.post('/api/projects/:id/git/checkout', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body as { branch?: string; create?: boolean };
    if (!body?.branch) return reply.code(400).send({ error: 'Branch name is required' });
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    try {
      const root = assertPathInAllowedRoots(project.root_path);
      await checkoutBranch(root, body.branch, Boolean(body.create));
      return await getGitStatus(root);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.post('/api/projects/:id/git/stage', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { paths?: string[] };
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    try {
      const root = assertPathInAllowedRoots(project.root_path);
      await stageFiles(root, body.paths);
      return await getGitStatus(root);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.post('/api/projects/:id/git/unstage', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { paths?: string[] };
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    try {
      const root = assertPathInAllowedRoots(project.root_path);
      await unstageFiles(root, body.paths);
      return await getGitStatus(root);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.post('/api/projects/:id/git/discard', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { paths?: string[] };
    if (!body.paths?.length) return reply.code(400).send({ error: 'Paths are required' });
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    try {
      const root = assertPathInAllowedRoots(project.root_path);
      await discardFiles(root, body.paths);
      return await getGitStatus(root);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.post('/api/projects/:id/git/commit', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { message?: string };
    if (!body.message?.trim()) return reply.code(400).send({ error: 'Commit message is required' });
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    try {
      const root = assertPathInAllowedRoots(project.root_path);
      const output = await commitChanges(root, body.message);
      logAudit(req.authUser!.id, 'git.commit', `${project.name}: ${body.message.slice(0, 80)}`, req.ip);
      const status = await getGitStatus(root);
      return { output, status };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.post('/api/projects/:id/git/pull', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    try {
      const root = assertPathInAllowedRoots(project.root_path);
      const output = await pullRepo(root);
      const status = await getGitStatus(root);
      return { output, status };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.post('/api/projects/:id/git/push', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    try {
      const root = assertPathInAllowedRoots(project.root_path);
      const output = await pushRepo(root);
      logAudit(req.authUser!.id, 'git.push', project.name, req.ip);
      const status = await getGitStatus(root);
      return { output, status };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.get('/api/projects/:id/git/diff', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { path: relPath, staged = 'false' } = req.query as { path?: string; staged?: string };
    if (!relPath) return reply.code(400).send({ error: 'Path is required' });
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    try {
      const root = assertPathInAllowedRoots(project.root_path);
      return await getGitDiff(root, relPath, staged === 'true');
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.get('/api/projects/:id/git/log', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { limit = '20' } = req.query as { limit?: string };
    const project = getProjectById(id);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    try {
      const root = assertPathInAllowedRoots(project.root_path);
      const commits = await getGitLog(root, Number(limit) || 20);
      return { commits };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });
}
