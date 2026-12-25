import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PromptAttachment } from '../antigravity/acp-bridge.js';
import {
  getActiveAgyProfileId,
  getAgyProfileEnv,
  getProjectAgyProfileId,
} from '../antigravity/agy-profiles.js';
import { logAudit, requireAdmin, requireAuth } from '../auth/session.js';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { canUserAccessProject } from '../projects/access.js';
import { assertPathInAllowedRoots } from '../projects/fs-safe.js';
import { applyRunAsEnv } from '../system/cli-identity.js';

export type SkillSource = 'workspace' | 'project' | 'gemini' | 'codex';

export interface SkillRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  content: string;
  source: SkillSource;
  filePath?: string;
  updatedAt: number;
}

export interface SkillTargetInfo {
  available: boolean;
  label: string;
  path?: string;
}

const SLUG_REGEX = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const SKILL_SOURCE_VALUES = ['workspace', 'project', 'gemini', 'codex'] as const;

const SkillBodySchema = z.object({
  slug: z.string().trim().toLowerCase().regex(SLUG_REGEX, 'Slug must use lowercase letters, numbers, - or _'),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(240).optional().default(''),
  content: z.string().trim().min(1).max(32000),
});

const SkillSyncSchema = z
  .object({
    from: z.enum(SKILL_SOURCE_VALUES),
    to: z.enum(SKILL_SOURCE_VALUES),
    slug: z.string().trim().toLowerCase().regex(SLUG_REGEX, 'Invalid skill slug').optional(),
    projectId: z.string().min(1).optional(),
    overwrite: z.boolean().optional().default(true),
  })
  .refine((data) => data.from !== data.to, {
    message: 'Source and target must be different',
  });

function parseSkillMarkdown(raw: string, fallbackSlug: string): { name: string; description: string; body: string } {
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!fmMatch) {
    return { name: fallbackSlug, description: '', body: raw.trim() };
  }
  const frontmatter = fmMatch[1];
  const body = fmMatch[2].trim();
  const nameMatch = frontmatter.match(/^name:\s*(.+)$/m);
  const descMatch = frontmatter.match(/^description:\s*(.+)$/m);
  const clean = (value: string | undefined) => {
    if (!value) return '';
    const trimmed = value.trim();
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
      return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    return trimmed;
  };
  return {
    name: clean(nameMatch?.[1]) || fallbackSlug,
    description: clean(descMatch?.[1]),
    body: body || raw.trim(),
  };
}

function escapeYamlDoubleQuoted(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ').trim();
}

function formatSkillMarkdown(skill: { name: string; description: string; content: string }): string {
  const lines = ['---', `name: "${escapeYamlDoubleQuoted(skill.name)}"`];
  if (skill.description.trim()) {
    lines.push(`description: "${escapeYamlDoubleQuoted(skill.description)}"`);
  }
  lines.push('---', '', skill.content.trim(), '');
  return lines.join('\n');
}

function dedupeDirs(dirs: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const dir of dirs) {
    const resolved = path.resolve(dir);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(resolved);
    }
  }
  return result;
}

function resolveGeminiSkillDirs(userId?: string, projectId?: string): { scanDirs: string[]; writeDir: string } {
  let baseEnv: NodeJS.ProcessEnv = { ...process.env };
  try {
    const profileId = userId ? getProjectAgyProfileId(userId, projectId) : getActiveAgyProfileId();
    baseEnv = applyRunAsEnv(getAgyProfileEnv(profileId), 'agy');
  } catch {
    // Fall back to process env when profile lookup is unavailable
  }
  const home = baseEnv.HOME || baseEnv.USERPROFILE || os.homedir();
  const scanDirs = dedupeDirs([
    path.join(home, '.gemini', 'antigravity', 'skills'),
    path.join(home, '.gemini', 'config', 'skills'),
    path.join(home, '.gemini', 'skills'),
  ]);
  const writeDir = scanDirs.find((dir) => fs.existsSync(dir)) ?? path.join(home, '.gemini', 'skills');
  return { scanDirs, writeDir };
}

function resolveCodexSkillDirs(): { scanDirs: string[]; writeDir: string } {
  const codexSkills = path.join(config.codex.home, 'skills');
  const homeCodexSkills = path.join(os.homedir(), '.codex', 'skills');
  const scanDirs = dedupeDirs([codexSkills, homeCodexSkills]);
  const writeDir =
    config.codex.bin || fs.existsSync(config.codex.home) ? path.resolve(codexSkills) : path.resolve(homeCodexSkills);
  return { scanDirs, writeDir };
}

function resolveProjectSkillDirs(projectRoot?: string): { scanDirs: string[]; writeDir: string } | null {
  if (!projectRoot) return null;
  try {
    const validRoot = assertPathInAllowedRoots(projectRoot);
    const agentsSkills = path.join(validRoot, '.agents', 'skills');
    const geminiSkills = path.join(validRoot, '.gemini', 'skills');
    return {
      scanDirs: dedupeDirs([agentsSkills, geminiSkills]),
      writeDir: path.resolve(agentsSkills),
    };
  } catch {
    return null;
  }
}

function scanSkillsInDirs(dirs: string[], source: Exclude<SkillSource, 'workspace'>): SkillRecord[] {
  const results: SkillRecord[] = [];
  const seen = new Set<string>();

  for (const base of dirs) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(base, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const slug = entry.name.toLowerCase();
      if (!SLUG_REGEX.test(slug) || seen.has(slug)) continue;
      const skillFile = path.join(base, entry.name, 'SKILL.md');
      try {
        const stat = fs.statSync(skillFile);
        if (!stat.isFile() || stat.size > 65536) continue;
        const raw = fs.readFileSync(skillFile, 'utf8');
        const parsed = parseSkillMarkdown(raw, slug);
        seen.add(slug);
        results.push({
          id: `${source}:${slug}`,
          slug,
          name: parsed.name,
          description: parsed.description,
          content: parsed.body,
          source,
          filePath: skillFile,
          updatedAt: Math.round(stat.mtimeMs),
        });
        if (results.length >= 60) return results;
      } catch {
        // Ignore unreadable skill files
      }
    }
  }
  return results;
}

function listWorkspaceSkills(): SkillRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT id, slug, name, description, content, updated_at FROM workspace_skills ORDER BY updated_at DESC')
    .all() as Array<{ id: string; slug: string; name: string; description: string; content: string; updated_at: number }>;

  return rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    content: row.content,
    source: 'workspace' as const,
    updatedAt: row.updated_at,
  }));
}

export function listSkills(
  projectRoot?: string,
  opts?: { userId?: string; projectId?: string; includeAllSources?: boolean },
): SkillRecord[] {
  const workspaceSkills = listWorkspaceSkills();
  const projectDirs = resolveProjectSkillDirs(projectRoot);
  const projectSkills = projectDirs ? scanSkillsInDirs(projectDirs.scanDirs, 'project') : [];
  const geminiSkills = scanSkillsInDirs(resolveGeminiSkillDirs(opts?.userId, opts?.projectId).scanDirs, 'gemini');
  const codexSkills = scanSkillsInDirs(resolveCodexSkillDirs().scanDirs, 'codex');

  const combined = [...workspaceSkills, ...projectSkills, ...geminiSkills, ...codexSkills];
  if (opts?.includeAllSources) {
    return combined;
  }

  const seenSlugs = new Set<string>();
  const deduped: SkillRecord[] = [];
  for (const item of combined) {
    if (!seenSlugs.has(item.slug)) {
      seenSlugs.add(item.slug);
      deduped.push(item);
    }
  }
  return deduped;
}

function writeSkillToDirectory(baseDir: string, skill: SkillRecord, existingFilePath?: string): string {
  const resolvedBase = path.resolve(baseDir);
  const targetFile = existingFilePath
    ? path.resolve(existingFilePath)
    : path.join(resolvedBase, skill.slug, 'SKILL.md');

  if (!existingFilePath) {
    const rel = path.relative(resolvedBase, targetFile);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('Invalid target skill path');
    }
  }

  fs.mkdirSync(path.dirname(targetFile), { recursive: true });
  fs.writeFileSync(targetFile, formatSkillMarkdown(skill), 'utf8');
  return targetFile;
}

export function resolveSkillAttachments(text: string, projectRoot?: string): PromptAttachment[] {
  if (!text) return [];
  const tokenRe = /(?:^|[\s(])([/@]([a-z0-9][a-z0-9_-]{0,47}))(?=$|[\s.,;:!?)])/gi;
  const slugs: string[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(text)) !== null) {
    const slug = match[2].toLowerCase();
    if (!seen.has(slug)) {
      seen.add(slug);
      slugs.push(slug);
      if (slugs.length >= 5) break;
    }
  }
  if (!slugs.length) return [];

  const allSkills = listSkills(projectRoot);
  const bySlug = new Map(allSkills.map((s) => [s.slug, s]));
  const attachments: PromptAttachment[] = [];
  for (const slug of slugs) {
    const skill = bySlug.get(slug);
    if (!skill) continue;
    const data = `# Skill: ${skill.name} (/${skill.slug})\n\n${skill.content}`;
    attachments.push({
      kind: 'text',
      name: `skill-${skill.slug}.md`,
      mimeType: 'text/markdown',
      data,
      size: Buffer.byteLength(data, 'utf8'),
    });
  }
  return attachments;
}

export async function registerSkillRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/skills', { preHandler: requireAuth }, async (req) => {
    const { projectId, all } = req.query as { projectId?: string; all?: string };
    let projectRoot: string | undefined;
    if (projectId && canUserAccessProject(req.authUser!, projectId)) {
      const row = getDb().prepare('SELECT root_path FROM projects WHERE id = ?').get(projectId) as
        | { root_path: string }
        | undefined;
      projectRoot = row?.root_path;
    }
    const includeAllSources = all === '1' || all === 'true';
    const isAdmin = req.authUser!.role === 'admin';
    const rawSkills = listSkills(projectRoot, {
      userId: req.authUser!.id,
      projectId,
      includeAllSources,
    });
    const skills = isAdmin
      ? rawSkills
      : rawSkills.map(({ filePath: _filePath, ...rest }) => rest);

    const projectDirs = resolveProjectSkillDirs(projectRoot);
    const geminiDirs = resolveGeminiSkillDirs(req.authUser!.id, projectId);
    const codexDirs = resolveCodexSkillDirs();

    const targets: Record<SkillSource, SkillTargetInfo> = {
      workspace: { available: true, label: 'DB' },
      project: {
        available: Boolean(projectDirs),
        label: '.agents',
        ...(isAdmin && projectDirs ? { path: projectDirs.writeDir } : {}),
      },
      gemini: {
        available: true,
        label: 'Gemini',
        ...(isAdmin ? { path: geminiDirs.writeDir } : {}),
      },
      codex: {
        available: true,
        label: 'Codex',
        ...(isAdmin ? { path: codexDirs.writeDir } : {}),
      },
    };

    return { skills, targets };
  });

  app.post('/api/skills/sync', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = SkillSyncSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid sync payload' });
    }
    const { from, to, slug, projectId, overwrite } = parsed.data;

    let projectRoot: string | undefined;
    if (from === 'project' || to === 'project') {
      if (!projectId) {
        return reply.code(400).send({ error: 'Open a project first to sync with .agents/skills.' });
      }
      if (!canUserAccessProject(req.authUser!, projectId)) {
        return reply.code(403).send({ error: 'Access denied for this project.' });
      }
      const row = getDb().prepare('SELECT root_path FROM projects WHERE id = ?').get(projectId) as
        | { root_path: string }
        | undefined;
      if (!row) {
        return reply.code(404).send({ error: 'Project not found.' });
      }
      projectRoot = row.root_path;
    }

    const resolveSourceList = (source: SkillSource): { skills: SkillRecord[]; writeDir?: string } => {
      if (source === 'workspace') {
        return { skills: listWorkspaceSkills() };
      }
      if (source === 'project') {
        const dirs = resolveProjectSkillDirs(projectRoot);
        if (!dirs) throw new Error('Project directory is unavailable.');
        return { skills: scanSkillsInDirs(dirs.scanDirs, 'project'), writeDir: dirs.writeDir };
      }
      if (source === 'gemini') {
        const dirs = resolveGeminiSkillDirs(req.authUser!.id, projectId);
        return { skills: scanSkillsInDirs(dirs.scanDirs, 'gemini'), writeDir: dirs.writeDir };
      }
      const dirs = resolveCodexSkillDirs();
      return { skills: scanSkillsInDirs(dirs.scanDirs, 'codex'), writeDir: dirs.writeDir };
    };

    const sourceList = resolveSourceList(from).skills;
    const toSync = slug ? sourceList.filter((item) => item.slug === slug) : sourceList;
    if (slug && toSync.length === 0) {
      return reply.code(404).send({ error: `Skill /${slug} not found in ${from}.` });
    }

    const targetInfo = resolveSourceList(to);
    const existingBySlug = new Map(targetInfo.skills.map((item) => [item.slug, item]));
    const db = getDb();
    let synced = 0;
    let skipped = 0;

    for (const skill of toSync) {
      const existing = existingBySlug.get(skill.slug);
      if (existing && !overwrite) {
        skipped++;
        continue;
      }
      if (to === 'workspace') {
        const now = Date.now();
        if (existing) {
          db.prepare(
            'UPDATE workspace_skills SET name = ?, description = ?, content = ?, updated_at = ? WHERE id = ?',
          ).run(skill.name, skill.description, skill.content, now, existing.id);
        } else {
          db.prepare(
            'INSERT INTO workspace_skills (id, slug, name, description, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          ).run(crypto.randomUUID(), skill.slug, skill.name, skill.description, skill.content, now, now);
        }
        synced++;
      } else {
        writeSkillToDirectory(targetInfo.writeDir!, skill, existing?.filePath);
        synced++;
      }
    }

    logAudit(req.authUser!.id, 'skill_sync', `${from}->${to}:${slug ?? 'all'}(${synced})`, req.ip);
    return { ok: true, synced, skipped, total: toSync.length };
  });

  app.post('/api/skills', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = SkillBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid skill payload' });
    }
    const db = getDb();
    const existing = db.prepare('SELECT id FROM workspace_skills WHERE slug = ?').get(parsed.data.slug);
    if (existing) {
      return reply.code(409).send({ error: `Skill /${parsed.data.slug} already exists.` });
    }

    const id = crypto.randomUUID();
    const now = Date.now();
    db.prepare(
      'INSERT INTO workspace_skills (id, slug, name, description, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(id, parsed.data.slug, parsed.data.name, parsed.data.description, parsed.data.content, now, now);

    logAudit(req.authUser!.id, 'skill_create', parsed.data.slug, req.ip);
    return {
      skill: {
        id,
        slug: parsed.data.slug,
        name: parsed.data.name,
        description: parsed.data.description,
        content: parsed.data.content,
        source: 'workspace',
        updatedAt: now,
      } satisfies SkillRecord,
    };
  });

  app.put('/api/skills/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = SkillBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid skill payload' });
    }
    const db = getDb();
    const existing = db.prepare('SELECT id FROM workspace_skills WHERE id = ?').get(id);
    if (!existing) {
      return reply.code(404).send({ error: 'Skill not found' });
    }
    const duplicate = db
      .prepare('SELECT id FROM workspace_skills WHERE slug = ? AND id != ?')
      .get(parsed.data.slug, id);
    if (duplicate) {
      return reply.code(409).send({ error: `Skill /${parsed.data.slug} already exists.` });
    }

    const now = Date.now();
    db.prepare(
      'UPDATE workspace_skills SET slug = ?, name = ?, description = ?, content = ?, updated_at = ? WHERE id = ?',
    ).run(parsed.data.slug, parsed.data.name, parsed.data.description, parsed.data.content, now, id);

    logAudit(req.authUser!.id, 'skill_update', parsed.data.slug, req.ip);
    return {
      skill: {
        id,
        slug: parsed.data.slug,
        name: parsed.data.name,
        description: parsed.data.description,
        content: parsed.data.content,
        source: 'workspace',
        updatedAt: now,
      } satisfies SkillRecord,
    };
  });

  app.delete('/api/skills/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const db = getDb();
    const existing = db.prepare('SELECT slug FROM workspace_skills WHERE id = ?').get(id) as
      | { slug: string }
      | undefined;
    if (!existing) {
      return reply.code(404).send({ error: 'Skill not found' });
    }
    db.prepare('DELETE FROM workspace_skills WHERE id = ?').run(id);
    logAudit(req.authUser!.id, 'skill_delete', existing.slug, req.ip);
    return { ok: true };
  });
}
