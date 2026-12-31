import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { browseProjectFolders, requireProjectParent } from './project-browser.js';
import { logAudit, requireAdmin, requireAuth, requireChatAccess, type AuthUser } from '../auth/session.js';
import { canUserAccessProject } from './access.js';
import { isRestScriptsWorkspace } from '../rest-client/ai-policy.js';
import { runProjectVerification } from './verify-hook.js';
import { inspectProjectServices } from '../system/project-services.js';
import { inspectProjectTasks } from '../system/project-tasks.js';
import {
  assertPathInAllowedRoots,
  assertPathInProject,
  getAllowedRoots,
  isWithinBase,
  PathAccessError,
  toProjectRelative,
} from './fs-safe.js';
import {
  checkoutBranch,
  commitChanges,
  discardFiles,
  discoverGitReposWithStatus,
  getGitBranches,
  getGitDiff,
  getGitLog,
  getGitStatus,
  pullRepo,
  pushRepo,
  resolveGitRepoRoot,
  stageFiles,
  unstageFiles,
} from './git.js';
import { getGitCommitDetails, getGitCommitFileDiff, GitHistoryError } from './git-history.js';
import {
  InvalidSearchQueryError,
  MAX_READ_BYTES,
  PROJECT_IGNORED_DIRS,
  replaceInProject,
  searchProject,
} from './project-search.js';

const ProjectSearchSchema = z.object({
  query: z.string().min(1).max(256).refine(value => value.trim().length > 0 && !/[\r\n\0]/.test(value)),
  mode: z.enum(['all', 'files', 'text']).optional().default('all'),
  showHidden: z.boolean().default(false),
  caseSensitive: z.boolean().optional().default(false),
  wholeWord: z.boolean().optional().default(false),
  useRegex: z.boolean().optional().default(false),
  include: z.string().max(256).optional(),
});

const ProjectReplaceSchema = z.object({
  query: z.string().min(1).max(256).refine(value => value.trim().length > 0 && !/[\r\n\0]/.test(value)),
  replacement: z.string().max(1024).refine(value => !value.includes('\0')),
  showHidden: z.boolean().default(false),
  caseSensitive: z.boolean().optional().default(false),
  wholeWord: z.boolean().optional().default(false),
  useRegex: z.boolean().optional().default(false),
  include: z.string().max(256).optional(),
  filePaths: z.array(z.string().min(1).max(1024)).max(500).optional(),
});
const MAX_CONCURRENT_SEARCHES = 4;
let activeSearches = 0;

const CreateProjectSchema = z.object({
  name: z.string().trim().min(1).max(80),
  rootPath: z.string().trim().min(1).max(512),
  description: z.string().max(256).optional().default(''),
});

const NewProjectFolderSchema = z.object({
  parentPath: z.string().min(1).max(1024),
  name: z.string().trim().min(1).max(80),
  registerProject: z.boolean().default(true),
}).strict();

const PREVIEW_IMAGE_MIMES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
};

const MAX_PREVIEW_BYTES = 15 * 1024 * 1024;

const PREVIEW_SAFE_TMP_EXTS = new Set([
  ...Object.keys(PREVIEW_IMAGE_MIMES),
  '.md', '.markdown', '.txt', '.json', '.csv', '.log', '.pdf', '.html',
]);

function resolvePreviewFile(projectRoot: string, rawInput: string): string {
  const realProjectRoot = assertPathInAllowedRoots(projectRoot);
  const withoutHash = rawInput.split('#')[0]?.trim() ?? '';
  if (!withoutHash || withoutHash.includes('\0')) {
    throw new PathAccessError('Invalid file path', 400);
  }

  let candidate = withoutHash;
  if (/^file:\/\//i.test(withoutHash)) {
    try {
      candidate = fileURLToPath(withoutHash);
    } catch {
      candidate = decodeURIComponent(withoutHash.replace(/^file:\/\//i, ''));
      if (/^\/[A-Za-z]:/.test(candidate)) candidate = candidate.slice(1);
    }
  }

  const absCandidate = path.isAbsolute(candidate)
    ? path.resolve(candidate)
    : path.resolve(realProjectRoot, candidate);

  let resolved: string;
  try {
    resolved = fs.realpathSync(absCandidate);
  } catch {
    throw new PathAccessError('File not found', 404);
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new PathAccessError('File not found', 404);
  }

  if (isWithinBase(resolved, realProjectRoot)) {
    return resolved;
  }

  const artifactRoots = new Set<string>();
  const baseHomes = [
    os.homedir(),
    path.resolve(path.dirname(config.dbPath), '..'),
    process.env.HOME ?? '',
  ].filter(Boolean);
  for (const home of baseHomes) {
    for (const sub of ['antigravity', 'antigravity-cli']) {
      const base = path.join(home, '.gemini', sub, 'brain');
      try {
        if (fs.existsSync(base)) artifactRoots.add(fs.realpathSync(base));
      } catch {
        // Ignore inaccessible artifact root
      }
    }
  }

  for (const root of artifactRoots) {
    if (isWithinBase(resolved, root)) {
      return resolved;
    }
  }

  try {
    const realTmp = fs.realpathSync(os.tmpdir());
    const name = path.basename(resolved);
    const ext = path.extname(name).toLowerCase();
    if (isWithinBase(resolved, realTmp) && !name.startsWith('.') && PREVIEW_SAFE_TMP_EXTS.has(ext)) {
      return resolved;
    }
  } catch {
    // Ignore tmpdir resolution error
  }

  throw new PathAccessError('Access denied: file is outside previewable locations', 403);
}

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

function handlePathError(err: unknown, reply: FastifyReply) {
  if (err instanceof PathAccessError) {
    return reply.code(err.statusCode).send({ error: err.message });
  }
  const msg = err instanceof Error ? err.message : 'Internal error';
  return reply.code(400).send({ error: msg });
}

function isAllowedProject(rootPath: string): boolean {
  try {
    assertPathInAllowedRoots(rootPath);
    return true;
  } catch (err) {
    if (err instanceof PathAccessError) return false;
    throw err;
  }
}

export function getProjectById(projectId: string): { id: string; name: string; root_path: string; verify_command: string; auto_verify: number } | null {
  const db = getDb();
  const row = db
    .prepare('SELECT id, name, root_path, verify_command, auto_verify FROM projects WHERE id = ?')
    .get(projectId) as { id: string; name: string; root_path: string; verify_command: string; auto_verify: number } | undefined;
  return row && isAllowedProject(row.root_path) ? row : null;
}

function requireProjectForUser(
  projectId: string,
  user: AuthUser,
  reply: FastifyReply,
): { id: string; name: string; root_path: string; verify_command: string; auto_verify: number } | null {
  const project = getProjectById(projectId);
  if (!project) {
    reply.code(404).send({ error: 'Project not found' });
    return null;
  }
  if (!canUserAccessProject(user, projectId)) {
    reply.code(403).send({ error: 'Access denied: project is not assigned to this account' });
    return null;
  }
  return project;
}

export async function registerProjectRoutes(app: FastifyInstance): Promise<void> {
  // --- Partition Roots (Workspace Jail) ---
  app.get('/api/roots', { preHandler: requireAuth }, async (req) => {
    if (req.authUser!.role !== 'admin') return { roots: [] };
    return { roots: getAllowedRoots() };
  });

  app.get('/api/roots/browse', { preHandler: requireAdmin }, async (req, reply) => {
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
  app.get('/api/projects/browse', { preHandler: requireAdmin }, async (req, reply) => {
    const query = z.object({ path: z.string().min(1).max(1024).optional() }).safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: 'Invalid folder path' });
    try {
      return browseProjectFolders(query.data.path);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });
  app.get('/api/projects', { preHandler: requireAuth }, async (req) => {
    const db = getDb();
    const user = req.authUser!;
    const allProjects = db
      .prepare(
        'SELECT id, name, root_path, description, default_model, verify_command, auto_verify, last_opened_at, created_at FROM projects ORDER BY COALESCE(last_opened_at, created_at) DESC',
      )
      .all() as Array<{ id: string; root_path: string }>;
    return {
      projects: allProjects.filter(
        (project) => isAllowedProject(project.root_path) && canUserAccessProject(user, project.id, project.root_path),
      ),
    };
  });

  app.post('/api/projects/new-folder', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = NewProjectFolderSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Choose a parent folder and enter a folder name.' });
    const { name, parentPath, registerProject } = parsed.data;
    // Only one portable directory name, never a path or a hidden system folder.
    if (/^[.]|[.]$|[<>:"/\\|?*\x00-\x1f\x7f]/u.test(name) || /^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:\s*\.|$)/iu.test(name)) {
      return reply.code(400).send({ error: 'Enter a single folder name without slashes, reserved names, or leading/trailing dots.' });
    }
    let parent: string;
    try { parent = requireProjectParent(parentPath); }
    catch (err) { return handlePathError(err, reply); }
    const root = path.join(parent, name);
    const db = getDb();
    if (db.prepare('SELECT 1 FROM projects WHERE root_path = ?').get(root)) {
      return reply.code(409).send({ error: 'That project folder is already registered.' });
    }
    try {
      fs.mkdirSync(root, { mode: 0o700 });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') return reply.code(409).send({ error: 'That name already exists here. Choose another name or use Open a folder.' });
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return reply.code(403).send({ error: 'The service cannot write to the selected parent folder.' });
      return reply.code(500).send({ error: 'Could not create the project folder.' });
    }
    try {
      const verifiedRoot = requireProjectParent(root);
      if (!registerProject) {
        logAudit(req.authUser!.id, 'projects.mkdir', verifiedRoot, req.ip);
        return reply.code(201).send({ path: verifiedRoot });
      }
      const project = db.transaction(() => {
        const id = crypto.randomUUID();
        const now = Date.now();
        db.prepare('INSERT INTO projects (id, name, root_path, last_opened_at, created_at) VALUES (?, ?, ?, ?, ?)').run(id, name, verifiedRoot, now, now);
        logAudit(req.authUser!.id, 'projects.create', verifiedRoot, req.ip);
        return db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
      })();
      return reply.code(201).send({ project });
    } catch (err) {
      req.log.error({ err }, 'Could not finalize new folder');
      if (!registerProject) return reply.code(500).send({ error: 'The folder was created but could not be opened. Refresh the folder list to retry.' });
      // Keep the folder; automatic deletion could remove data added by another process.
      return reply.code(500).send({ error: 'The folder was created but could not be registered. Use Open a folder to retry.' });
    }
  });

  app.post('/api/projects', { preHandler: requireAdmin }, async (req, reply) => {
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

  app.delete('/api/projects/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    const db = getDb();
    db.prepare('DELETE FROM projects WHERE id = ?').run(id);
    logAudit(req.authUser!.id, 'projects.delete', project.root_path, req.ip);
    return { ok: true };
  });

  // --- Files ---
  app.post('/api/projects/:id/search', { preHandler: requireAuth, bodyLimit: 4096 }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = ProjectSearchSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Enter a single-line search query (1–256 characters)' });
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    if (activeSearches >= MAX_CONCURRENT_SEARCHES) {
      return reply.code(429).send({ error: 'Too many project searches. Try again shortly.' });
    }

    const controller = new AbortController();
    const onClose = () => controller.abort();
    reply.raw.once('close', onClose);
    activeSearches++;
    try {
      const root = assertPathInProject(project.root_path, '.');
      return await searchProject(root, { ...parsed.data, signal: controller.signal });
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof InvalidSearchQueryError) return reply.code(400).send({ error: err.message });
      return handlePathError(err, reply);
    } finally {
      activeSearches--;
      reply.raw.off('close', onClose);
    }
  });

  app.post('/api/projects/:id/replace', { preHandler: requireAuth, bodyLimit: 65536 }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = ProjectReplaceSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Enter a valid single-line search query and replacement' });
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    if (activeSearches >= MAX_CONCURRENT_SEARCHES) {
      return reply.code(429).send({ error: 'Too many project searches. Try again shortly.' });
    }

    const controller = new AbortController();
    const onClose = () => controller.abort();
    reply.raw.once('close', onClose);
    activeSearches++;
    try {
      const root = assertPathInProject(project.root_path, '.');
      const result = await replaceInProject(root, { ...parsed.data, signal: controller.signal });
      if (result.filesChanged > 0) {
        logAudit(req.authUser!.id, 'projects.replace', `${project.root_path} (${result.replacedCount} in ${result.filesChanged} files)`, req.ip);
      }
      return result;
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof InvalidSearchQueryError) return reply.code(400).send({ error: err.message });
      return handlePathError(err, reply);
    } finally {
      activeSearches--;
      reply.raw.off('close', onClose);
    }
  });

  app.get('/api/projects/:id/tree', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { path: subPath = '', showHidden = 'false' } = req.query as {
      path?: string;
      showHidden?: string;
    };
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;

    try {
      const targetDir = assertPathInProject(project.root_path, subPath || '.');
      if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
        return reply.code(404).send({ error: 'Directory not found' });
      }

      const includeHidden = showHidden === 'true';
      const dirents = fs.readdirSync(targetDir, { withFileTypes: true });
      const entries = dirents
        .filter((d) => {
          if (!includeHidden && PROJECT_IGNORED_DIRS.has(d.name)) return false;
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

    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;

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

  app.get('/api/projects/:id/preview', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { path: filePath, raw, scope } = req.query as { path?: string; raw?: string; scope?: string };
    if (typeof filePath !== 'string' || !filePath) return reply.code(400).send({ error: 'File path is required' });

    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;

    try {
      const projectOnly = scope === 'project' || req.authUser!.role !== 'admin';
      const resolved = projectOnly ? assertPathInProject(project.root_path, filePath) : resolvePreviewFile(project.root_path, filePath);
      if (!fs.existsSync(resolved)) return reply.code(404).send({ error: 'File not found' });
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) return reply.code(404).send({ error: 'File not found' });
      const name = path.basename(resolved);
      const ext = path.extname(name).toLowerCase();
      const imageMime = PREVIEW_IMAGE_MIMES[ext];
      const isMarkdown = ext === '.md' || ext === '.markdown';
      const rawUrl = `/api/projects/${encodeURIComponent(id)}/preview?path=${encodeURIComponent(filePath)}&raw=1${projectOnly ? '&scope=project' : ''}`;

      if ((raw === '1' || imageMime) && stat.size > MAX_PREVIEW_BYTES) {
        return reply.code(413).send({ error: 'File exceeds 15MB preview limit' });
      }
      if (raw === '1') {
        const mimeType = imageMime ?? (ext === '.pdf' ? 'application/pdf' : 'text/plain; charset=utf-8');
        reply.header('Content-Type', mimeType);
        reply.header('Content-Disposition', 'inline');
        reply.header('X-Content-Type-Options', 'nosniff');
        reply.header('Cache-Control', 'private, max-age=60');
        if (ext === '.svg') {
          reply.header('Content-Security-Policy', 'sandbox');
        }
        return reply.send(fs.readFileSync(resolved));
      }

      if (imageMime) {
        return { name, path: resolved, kind: 'image', mimeType: imageMime, size: stat.size, rawUrl };
      }

      if (stat.size <= 512 * 1024) {
        const buf = fs.readFileSync(resolved);
        const sample = buf.subarray(0, Math.min(buf.length, 4096));
        if (!sample.includes(0)) {
          return {
            name,
            path: resolved,
            kind: isMarkdown ? 'markdown' : 'text',
            mimeType: isMarkdown ? 'text/markdown' : 'text/plain',
            size: stat.size,
            content: buf.toString('utf8'),
            rawUrl,
          };
        }
      }

      return { name, path: resolved, kind: 'unsupported', mimeType: 'application/octet-stream', size: stat.size, rawUrl };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.put('/api/projects/:id/file', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = WriteFileSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid file payload' });

    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;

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

    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;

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

    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;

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

    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;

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
  app.get('/api/projects/:id/git/repos', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    try {
      const root = assertPathInAllowedRoots(project.root_path);
      return await discoverGitReposWithStatus(root);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.get('/api/projects/:id/git/status', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { repo } = req.query as { repo?: string };
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    try {
      const root = resolveGitRepoRoot(assertPathInAllowedRoots(project.root_path), repo);
      return await getGitStatus(root);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.get('/api/projects/:id/git/branches', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { repo } = req.query as { repo?: string };
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    try {
      const root = resolveGitRepoRoot(assertPathInAllowedRoots(project.root_path), repo);
      return await getGitBranches(root);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.post('/api/projects/:id/git/checkout', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { repo: qRepo } = req.query as { repo?: string };
    const body = req.body as { branch?: string; create?: boolean; repo?: string };
    if (!body?.branch) return reply.code(400).send({ error: 'Branch name is required' });
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    try {
      const root = resolveGitRepoRoot(assertPathInAllowedRoots(project.root_path), body.repo ?? qRepo);
      await checkoutBranch(root, body.branch, Boolean(body.create));
      return await getGitStatus(root);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.post('/api/projects/:id/git/stage', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { repo: qRepo } = req.query as { repo?: string };
    const body = (req.body ?? {}) as { paths?: string[]; repo?: string };
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    try {
      const root = resolveGitRepoRoot(assertPathInAllowedRoots(project.root_path), body.repo ?? qRepo);
      await stageFiles(root, body.paths);
      return await getGitStatus(root);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.post('/api/projects/:id/git/unstage', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { repo: qRepo } = req.query as { repo?: string };
    const body = (req.body ?? {}) as { paths?: string[]; repo?: string };
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    try {
      const root = resolveGitRepoRoot(assertPathInAllowedRoots(project.root_path), body.repo ?? qRepo);
      await unstageFiles(root, body.paths);
      return await getGitStatus(root);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.post('/api/projects/:id/git/discard', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { repo: qRepo } = req.query as { repo?: string };
    const body = (req.body ?? {}) as { paths?: string[]; repo?: string };
    if (!body.paths?.length) return reply.code(400).send({ error: 'Paths are required' });
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    try {
      const root = resolveGitRepoRoot(assertPathInAllowedRoots(project.root_path), body.repo ?? qRepo);
      await discardFiles(root, body.paths);
      return await getGitStatus(root);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.post('/api/projects/:id/git/commit', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { repo: qRepo } = req.query as { repo?: string };
    const body = (req.body ?? {}) as { message?: string; repo?: string };
    if (!body.message?.trim()) return reply.code(400).send({ error: 'Commit message is required' });
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    try {
      const repoRel = body.repo ?? qRepo;
      const root = resolveGitRepoRoot(assertPathInAllowedRoots(project.root_path), repoRel);
      const output = await commitChanges(root, body.message);
      const targetLabel = repoRel ? `${project.name}/${repoRel}` : project.name;
      logAudit(req.authUser!.id, 'git.commit', `${targetLabel}: ${body.message.slice(0, 80)}`, req.ip);
      const status = await getGitStatus(root);
      return { output, status };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.post('/api/projects/:id/git/pull', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { repo: qRepo } = req.query as { repo?: string };
    const body = (req.body ?? {}) as { repo?: string };
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    try {
      const root = resolveGitRepoRoot(assertPathInAllowedRoots(project.root_path), body.repo ?? qRepo);
      const output = await pullRepo(root);
      const status = await getGitStatus(root);
      return { output, status };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.post('/api/projects/:id/git/push', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { repo: qRepo } = req.query as { repo?: string };
    const body = (req.body ?? {}) as { repo?: string };
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    try {
      const repoRel = body.repo ?? qRepo;
      const root = resolveGitRepoRoot(assertPathInAllowedRoots(project.root_path), repoRel);
      const output = await pushRepo(root);
      logAudit(req.authUser!.id, 'git.push', repoRel ? `${project.name}/${repoRel}` : project.name, req.ip);
      const status = await getGitStatus(root);
      return { output, status };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.get('/api/projects/:id/git/diff', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { path: relPath, staged = 'false', repo } = req.query as { path?: string; staged?: string; repo?: string };
    if (!relPath) return reply.code(400).send({ error: 'Path is required' });
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    try {
      const root = resolveGitRepoRoot(assertPathInAllowedRoots(project.root_path), repo);
      return await getGitDiff(root, relPath, staged === 'true');
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.get('/api/projects/:id/git/commits/:hash', { preHandler: requireAuth }, async (req, reply) => {
    const { id, hash } = req.params as { id: string; hash: string };
    const { repo } = req.query as { repo?: string };
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    try {
      const root = resolveGitRepoRoot(assertPathInAllowedRoots(project.root_path), repo);
      return await getGitCommitDetails(root, hash);
    } catch (err) {
      if (err instanceof GitHistoryError) return reply.code(err.statusCode).send({ error: err.message });
      return handlePathError(err, reply);
    }
  });

  app.get('/api/projects/:id/git/commits/:hash/diff', { preHandler: requireAuth }, async (req, reply) => {
    const { id, hash } = req.params as { id: string; hash: string };
    const { path: filePath, repo } = req.query as { path?: string; repo?: string };
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    try {
      const root = resolveGitRepoRoot(assertPathInAllowedRoots(project.root_path), repo);
      return await getGitCommitFileDiff(root, hash, filePath);
    } catch (err) {
      if (err instanceof GitHistoryError) return reply.code(err.statusCode).send({ error: err.message });
      return handlePathError(err, reply);
    }
  });

  app.get('/api/projects/:id/git/log', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { limit = '20', repo } = req.query as { limit?: string; repo?: string };
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    try {
      const root = resolveGitRepoRoot(assertPathInAllowedRoots(project.root_path), repo);
      const commits = await getGitLog(root, Number(limit) || 20);
      return { commits };
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.get('/api/projects/:id/services', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    try {
      const root = assertPathInAllowedRoots(project.root_path);
      return await inspectProjectServices(root);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.get('/api/projects/:id/tasks', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    try {
      const root = assertPathInAllowedRoots(project.root_path);
      return inspectProjectTasks(id, root);
    } catch (err) {
      return handlePathError(err, reply);
    }
  });

  app.patch('/api/projects/:id/verify-hook', { preHandler: requireChatAccess }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    if (isRestScriptsWorkspace(project.root_path)) {
      return reply.code(403).send({ error: 'Verification hook is disabled for REST Scripts internal workspace' });
    }
    const parsed = z.object({
      verifyCommand: z.string().trim().max(500),
      autoVerify: z.boolean(),
    }).safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid verification hook payload' });
    const db = getDb();
    db.prepare('UPDATE projects SET verify_command = ?, auto_verify = ? WHERE id = ?')
      .run(parsed.data.verifyCommand, parsed.data.autoVerify ? 1 : 0, project.id);
    logAudit(req.authUser!.id, 'project_verify_hook', 'project', project.id);
    return {
      verifyCommand: parsed.data.verifyCommand,
      autoVerify: parsed.data.autoVerify,
    };
  });

  app.post('/api/projects/:id/verify-run', { preHandler: requireChatAccess }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = requireProjectForUser(id, req.authUser!, reply);
    if (!project) return;
    if (isRestScriptsWorkspace(project.root_path)) {
      return reply.code(403).send({ error: 'Verification hook is disabled for REST Scripts internal workspace' });
    }
    const parsed = z.object({
      command: z.string().trim().max(500).optional(),
    }).safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid verification run payload' });
    const command = parsed.data.command || project.verify_command;
    if (!command.trim()) {
      return reply.code(400).send({ error: 'No verification command configured for this project.' });
    }
    try {
      return await runProjectVerification(project.root_path, command);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Verification failed' });
    }
  });
}
