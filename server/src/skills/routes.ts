import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PromptAttachment } from '../antigravity/acp-bridge.js';
import { logAudit, requireAdmin, requireAuth } from '../auth/session.js';
import { canUserAccessProject } from '../projects/access.js';
import { getDb } from '../db/index.js';
import { assertPathInAllowedRoots } from '../projects/fs-safe.js';

export interface SkillRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  content: string;
  source: 'workspace' | 'project';
  updatedAt: number;
}

const SLUG_REGEX = /^[a-z0-9][a-z0-9_-]{0,47}$/;

const SkillBodySchema = z.object({
  slug: z.string().trim().toLowerCase().regex(SLUG_REGEX, 'Slug must use lowercase letters, numbers, - or _'),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(240).optional().default(''),
  content: z.string().trim().min(1).max(32000),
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
  const clean = (value: string | undefined) =>
    value ? value.trim().replace(/^["']|["']$/g, '') : '';
  return {
    name: clean(nameMatch?.[1]) || fallbackSlug,
    description: clean(descMatch?.[1]),
    body: body || raw.trim(),
  };
}

function scanProjectSkills(projectRoot: string): SkillRecord[] {
  const results: SkillRecord[] = [];
  let validRoot: string;
  try {
    validRoot = assertPathInAllowedRoots(projectRoot);
  } catch {
    return results;
  }

  for (const base of [path.join(validRoot, '.agents', 'skills'), path.join(validRoot, '.gemini', 'skills')]) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(base, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const slug = entry.name.toLowerCase();
      if (!SLUG_REGEX.test(slug)) continue;
      const skillFile = path.join(base, entry.name, 'SKILL.md');
      try {
        const stat = fs.statSync(skillFile);
        if (!stat.isFile() || stat.size > 65536) continue;
        const raw = fs.readFileSync(skillFile, 'utf8');
        const parsed = parseSkillMarkdown(raw, slug);
        results.push({
          id: `project:${slug}`,
          slug,
          name: parsed.name,
          description: parsed.description,
          content: parsed.body,
          source: 'project',
          updatedAt: Math.round(stat.mtimeMs),
        });
        if (results.length >= 30) return results;
      } catch {
        // Ignore unreadable skill files
      }
    }
  }
  return results;
}

export function listSkills(projectRoot?: string): SkillRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT id, slug, name, description, content, updated_at FROM workspace_skills ORDER BY updated_at DESC')
    .all() as Array<{ id: string; slug: string; name: string; description: string; content: string; updated_at: number }>;

  const workspaceSkills: SkillRecord[] = rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    content: row.content,
    source: 'workspace',
    updatedAt: row.updated_at,
  }));

  if (!projectRoot) return workspaceSkills;

  const seenSlugs = new Set(workspaceSkills.map((s) => s.slug));
  for (const item of scanProjectSkills(projectRoot)) {
    if (!seenSlugs.has(item.slug)) {
      seenSlugs.add(item.slug);
      workspaceSkills.push(item);
    }
  }
  return workspaceSkills;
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
    const { projectId } = req.query as { projectId?: string };
    let projectRoot: string | undefined;
    if (projectId && canUserAccessProject(req.authUser!, projectId)) {
      const row = getDb().prepare('SELECT root_path FROM projects WHERE id = ?').get(projectId) as
        | { root_path: string }
        | undefined;
      projectRoot = row?.root_path;
    }
    return { skills: listSkills(projectRoot) };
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
