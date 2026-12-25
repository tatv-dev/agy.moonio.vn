import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireRestAccess } from '../auth/session.js';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { buildRestAiPolicyPrompt } from './ai-policy.js';
import {
  addRestHistory,
  bulkDeleteRest,
  clearRestHistory,
  createRestCollection,
  createRestEnvironment,
  createRestRequest,
  deleteRestCollection,
  deleteRestEnvironment,
  deleteRestRequest,
  duplicateRestRequest,
  getRestDeviceState,
  importRestCollection,
  listRestWorkspace,
  saveRestDeviceState,
  updateRestCollection,
  updateRestEnvironment,
  updateRestRequest,
  type ImportedRestFolder,
} from './store.js';

const DEVICE_COOKIE_NAME = 'agy_device_id';

function getOrSetDeviceId(req: FastifyRequest, reply: FastifyReply): string {
  const existing = req.cookies?.[DEVICE_COOKIE_NAME];
  if (typeof existing === 'string' && /^[a-f0-9-]{16,64}$/i.test(existing)) {
    return existing;
  }
  const created = crypto.randomUUID();
  reply.setCookie(DEVICE_COOKIE_NAME, created, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: 365 * 24 * 60 * 60,
  });
  return created;
}

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

const KeyValueSchema = z.object({
  key: z.string().max(512),
  value: z.string().max(8192),
  enabled: z.boolean().default(true),
});

const AuthSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }),
  z.object({ type: z.literal('bearer'), token: z.string().max(8192).default('') }),
  z.object({
    type: z.literal('basic'),
    username: z.string().max(256).default(''),
    password: z.string().max(1024).default(''),
  }),
  z.object({
    type: z.literal('apikey'),
    key: z.string().max(256).default(''),
    value: z.string().max(8192).default(''),
    addTo: z.enum(['header', 'query']).default('header'),
  }),
]);

const RequestSchema = z.object({
  collectionId: z.string().max(64).nullable().optional().default(null),
  name: z.string().trim().min(1, 'Request name is required').max(120),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']).default('GET'),
  url: z.string().trim().max(4096).default(''),
  params: z.array(KeyValueSchema).max(100).default([]),
  headers: z.array(KeyValueSchema).max(100).default([]),
  auth: AuthSchema.default({ type: 'none' }),
  bodyType: z.enum(['none', 'json', 'raw', 'urlencoded']).default('none'),
  bodyContent: z.string().max(2_000_000).default(''),
  preScript: z.string().max(100_000).default(''),
  postScript: z.string().max(100_000).default(''),
});

const SendSchema = z.object({
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']).default('GET'),
  url: z.string().trim().min(1, 'URL is required').max(4096),
  params: z.array(KeyValueSchema).max(100).default([]),
  headers: z.array(KeyValueSchema).max(100).default([]),
  auth: AuthSchema.default({ type: 'none' }),
  bodyType: z.enum(['none', 'json', 'raw', 'urlencoded']).default('none'),
  bodyContent: z.string().max(2_000_000).default(''),
  timeoutMs: z.coerce.number().int().min(1000).max(60_000).default(30_000),
});

const SavedTabSchema = z.object({
  tabId: z.string().min(1).max(64),
  savedId: z.string().max(64).nullable().default(null),
  collectionId: z.string().max(64).nullable().default(null),
  name: z.string().max(120).default('Untitled Request'),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']).default('GET'),
  url: z.string().max(4096).default(''),
  params: z.array(KeyValueSchema).max(100).default([]),
  headers: z.array(KeyValueSchema).max(100).default([]),
  auth: AuthSchema.default({ type: 'none' }),
  bodyType: z.enum(['none', 'json', 'raw', 'urlencoded']).default('none'),
  bodyContent: z.string().max(500_000).default(''),
  preScript: z.string().max(100_000).default(''),
  postScript: z.string().max(100_000).default(''),
  dirty: z.boolean().default(false),
});

const SavedEnvTabSchema = z.object({
  tabId: z.string().min(1).max(64),
  envId: z.string().max(64).nullable().default(null),
  name: z.string().max(120).default(''),
  variables: z.array(KeyValueSchema).max(200).default([]),
  dirty: z.boolean().default(false),
});

const DeviceStateSchema = z.object({
  activeEnvId: z.string().max(64).default(''),
  activeTabId: z.string().max(64).default('home'),
  tabs: z.array(SavedTabSchema).max(30).default([]),
  envTabs: z.array(SavedEnvTabSchema).max(20).default([]),
});

export async function registerRestClientRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/rest/workspace', { preHandler: requireRestAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const deviceId = getOrSetDeviceId(req, reply);
    return {
      ...listRestWorkspace(req.authUser!.id),
      deviceState: getRestDeviceState(req.authUser!.id, deviceId),
    };
  });

  app.put('/api/rest/device-state', { preHandler: requireRestAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = DeviceStateSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid device state' });
    }
    const deviceId = getOrSetDeviceId(req, reply);
    saveRestDeviceState(req.authUser!.id, deviceId, parsed.data);
    return { ok: true };
  });

  app.get('/api/rest/ai-workspace', { preHandler: requireRestAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!req.authUser?.permissions.chat) {
      return reply.code(403).send({ error: 'Access denied: CHAT permission is required for AI assistant' });
    }
    const scriptsDir = config.restScriptsDir;
    try {
      fs.mkdirSync(scriptsDir, { recursive: true });
      const readmePath = path.join(scriptsDir, 'README.md');
      if (!fs.existsSync(readmePath)) {
        fs.writeFileSync(
          readmePath,
          '# REST Scripts\n\nDedicated folder for standalone automated HTTP/REST API test scripts created and executed with AI in `/rest`.\n',
          'utf8',
        );
      }
      const agentsMdPath = path.join(scriptsDir, 'AGENTS.md');
      if (!fs.existsSync(agentsMdPath)) {
        fs.writeFileSync(agentsMdPath, `${buildRestAiPolicyPrompt(scriptsDir)}\n`, 'utf8');
      }
      const db = getDb();
      type ProjectRow = { id: string; name: string; root_path: string; description: string; default_model: string; last_opened_at: number | null; created_at: number };
      let project = db.prepare('SELECT * FROM projects WHERE root_path = ?').get(scriptsDir) as ProjectRow | undefined;
      const now = Date.now();
      if (!project) {
        const legacy = db
          .prepare("SELECT * FROM projects WHERE name IN ('API Test Scripts', 'REST Scripts') AND description = 'Dedicated workspace for API test scripts'")
          .get() as ProjectRow | undefined;
        if (legacy) {
          db.prepare('UPDATE projects SET name = ?, root_path = ? WHERE id = ?').run('REST Scripts', scriptsDir, legacy.id);
          project = db.prepare('SELECT * FROM projects WHERE id = ?').get(legacy.id) as ProjectRow | undefined;
        } else {
          const id = crypto.randomUUID();
          db.prepare(
            'INSERT INTO projects (id, name, root_path, description, default_model, last_opened_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          ).run(id, 'REST Scripts', scriptsDir, 'Dedicated workspace for API test scripts', 'default', now, now);
          project = db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as ProjectRow | undefined;
        }
      }
      if (project && req.authUser!.role !== 'admin') {
        db.prepare('INSERT OR IGNORE INTO user_project_access (user_id, project_id, created_at) VALUES (?, ?, ?)').run(
          req.authUser!.id,
          project.id,
          now,
        );
      }
      return { project };
    } catch (err) {
      return reply.code(500).send({
        error: err instanceof Error ? err.message : 'Failed to initialize API scripts workspace.',
      });
    }
  });

  app.post('/api/rest/collections', { preHandler: requireRestAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = z
      .object({
        name: z.string().trim().min(1, 'Collection name is required').max(120),
        colorToken: z.enum(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8']).default('c7'),
        parentId: z.string().max(64).nullable().optional().default(null),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid collection' });
    return {
      collection: createRestCollection(req.authUser!.id, parsed.data.name, parsed.data.colorToken, parsed.data.parentId),
    };
  });

  app.put('/api/rest/collections/:id', { preHandler: requireRestAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    const parsed = z
      .object({
        name: z.string().trim().min(1).max(120),
        colorToken: z.enum(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8']).default('c7'),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid collection' });
    const collection = updateRestCollection(req.authUser!.id, id, parsed.data.name, parsed.data.colorToken);
    if (!collection) return reply.code(404).send({ error: 'Collection not found' });
    return { collection };
  });

  app.delete('/api/rest/collections/:id', { preHandler: requireRestAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    if (!deleteRestCollection(req.authUser!.id, id)) return reply.code(404).send({ error: 'Collection not found' });
    return { ok: true };
  });

  app.post('/api/rest/requests', { preHandler: requireRestAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = RequestSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid request' });
    return { request: createRestRequest(req.authUser!.id, parsed.data) };
  });

  app.put('/api/rest/requests/:id', { preHandler: requireRestAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    const parsed = RequestSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid request' });
    const request = updateRestRequest(req.authUser!.id, id, parsed.data);
    if (!request) return reply.code(404).send({ error: 'Request not found' });
    return { request };
  });

  app.post('/api/rest/requests/:id/duplicate', { preHandler: requireRestAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    const request = duplicateRestRequest(req.authUser!.id, id);
    if (!request) return reply.code(404).send({ error: 'Request not found' });
    return { request };
  });

  app.delete('/api/rest/requests/:id', { preHandler: requireRestAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    if (!deleteRestRequest(req.authUser!.id, id)) return reply.code(404).send({ error: 'Request not found' });
    return { ok: true };
  });

  app.delete('/api/rest/history', { preHandler: requireRestAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    clearRestHistory(req.authUser!.id);
    return { ok: true };
  });

  app.post('/api/rest/bulk-delete', { preHandler: requireRestAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = z
      .object({
        collectionIds: z.array(z.string().max(64)).max(500).default([]),
        requestIds: z.array(z.string().max(64)).max(1000).default([]),
        historyIds: z.array(z.string().max(64)).max(500).default([]),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid bulk delete payload' });
    return bulkDeleteRest(req.authUser!.id, parsed.data);
  });

  app.post('/api/rest/collections/import', {
    preHandler: requireRestAccess,
    bodyLimit: 10 * 1024 * 1024,
  }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ImportRequestItemSchema = z.object({
      name: z.string().trim().min(1).max(160),
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']).default('GET'),
      url: z.string().trim().max(4096).default(''),
      params: z.array(KeyValueSchema).max(100).default([]),
      headers: z.array(KeyValueSchema).max(100).default([]),
      auth: AuthSchema.default({ type: 'none' }),
      bodyType: z.enum(['none', 'json', 'raw', 'urlencoded']).default('none'),
      bodyContent: z.string().max(2_000_000).default(''),
      preScript: z.string().max(100_000).default(''),
      postScript: z.string().max(100_000).default(''),
    });
    const ImportFolderSchema: z.ZodType<ImportedRestFolder, z.ZodTypeDef, unknown> = z.lazy(() =>
      z.object({
        name: z.string().trim().min(1).max(120),
        requests: z.array(ImportRequestItemSchema).max(500).default([]),
        folders: z.array(ImportFolderSchema).max(200).optional().default([]),
      }),
    );
    const parsed = z
      .object({
        name: z.string().trim().min(1, 'Collection name is required').max(120),
        colorToken: z.enum(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8']).default('c7'),
        requests: z.array(ImportRequestItemSchema).max(500).default([]),
        folders: z.array(ImportFolderSchema).max(200).default([]),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid import payload' });
    }
    return importRestCollection(
      req.authUser!.id,
      parsed.data.name,
      parsed.data.colorToken,
      parsed.data.requests,
      parsed.data.folders,
    );
  });

  app.post('/api/rest/environments', { preHandler: requireRestAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = z
      .object({
        name: z.string().trim().min(1, 'Environment name is required').max(120),
        variables: z.array(KeyValueSchema).max(200).default([]),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid environment' });
    }
    return { environment: createRestEnvironment(req.authUser!.id, parsed.data.name, parsed.data.variables) };
  });

  app.put('/api/rest/environments/:id', { preHandler: requireRestAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    const parsed = z
      .object({
        name: z.string().trim().min(1, 'Environment name is required').max(120),
        variables: z.array(KeyValueSchema).max(200).default([]),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid environment' });
    }
    const environment = updateRestEnvironment(req.authUser!.id, id, parsed.data.name, parsed.data.variables);
    if (!environment) return reply.code(404).send({ error: 'Environment not found' });
    return { environment };
  });

  app.delete('/api/rest/environments/:id', { preHandler: requireRestAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    if (!deleteRestEnvironment(req.authUser!.id, id)) {
      return reply.code(404).send({ error: 'Environment not found' });
    }
    return { ok: true };
  });

  app.post('/api/rest/send', {
    preHandler: requireRestAccess,
    bodyLimit: 3 * 1024 * 1024,
  }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = SendSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid request' });

    const data = parsed.data;
    let targetUrl: URL;
    try {
      const normalized = /^https?:\/\//i.test(data.url) ? data.url : `http://${data.url}`;
      targetUrl = new URL(normalized);
      if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
        throw new Error('Only http:// and https:// URLs are supported');
      }
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Invalid URL' });
    }

    for (const p of data.params) {
      if (p.enabled && p.key.trim()) {
        targetUrl.searchParams.append(p.key.trim(), p.value);
      }
    }

    const headers = new Headers();
    for (const h of data.headers) {
      if (h.enabled && h.key.trim()) {
        headers.set(h.key.trim(), h.value);
      }
    }

    if (data.auth.type === 'bearer' && data.auth.token) {
      headers.set('Authorization', `Bearer ${data.auth.token}`);
    } else if (data.auth.type === 'basic') {
      const encoded = Buffer.from(`${data.auth.username}:${data.auth.password}`, 'utf8').toString('base64');
      headers.set('Authorization', `Basic ${encoded}`);
    } else if (data.auth.type === 'apikey' && data.auth.key.trim()) {
      if (data.auth.addTo === 'query') {
        targetUrl.searchParams.append(data.auth.key.trim(), data.auth.value);
      } else {
        headers.set(data.auth.key.trim(), data.auth.value);
      }
    }

    let body: string | undefined;
    if (data.method !== 'GET' && data.method !== 'HEAD' && data.bodyType !== 'none') {
      if (data.bodyType === 'json') {
        if (!headers.has('content-type')) headers.set('Content-Type', 'application/json');
        body = data.bodyContent;
      } else if (data.bodyType === 'urlencoded') {
        if (!headers.has('content-type')) headers.set('Content-Type', 'application/x-www-form-urlencoded');
        body = data.bodyContent;
      } else {
        if (!headers.has('content-type')) headers.set('Content-Type', 'text/plain; charset=utf-8');
        body = data.bodyContent;
      }
    }

    const started = Date.now();
    try {
      const res = await fetch(targetUrl.toString(), {
        method: data.method,
        headers,
        body,
        redirect: 'follow',
        signal: AbortSignal.timeout(data.timeoutMs),
      });
      const buf = Buffer.from(await res.arrayBuffer());
      const durationMs = Date.now() - started;
      const truncated = buf.length > MAX_RESPONSE_BYTES;
      const slice = truncated ? buf.subarray(0, MAX_RESPONSE_BYTES) : buf;
      const text = slice.toString('utf8');
      const contentType = res.headers.get('content-type') || '';
      const isJson = contentType.toLowerCase().includes('json') || /^\s*[\[{]/.test(text);

      const historyItem = addRestHistory(req.authUser!.id, {
        status: res.status,
        durationMs,
        sizeBytes: buf.length,
        request: {
          method: data.method,
          url: data.url,
          params: data.params,
          headers: data.headers,
          auth: data.auth,
          bodyType: data.bodyType,
          bodyContent: data.bodyContent,
        },
      });

      return {
        status: res.status,
        statusText: res.statusText,
        durationMs,
        sizeBytes: buf.length,
        truncated,
        contentType,
        headers: [...res.headers.entries()],
        body: text,
        isJson,
        historyItem,
      };
    } catch (err) {
      const durationMs = Date.now() - started;
      addRestHistory(req.authUser!.id, {
        status: null,
        durationMs,
        sizeBytes: 0,
        request: {
          method: data.method,
          url: data.url,
          params: data.params,
          headers: data.headers,
          auth: data.auth,
          bodyType: data.bodyType,
          bodyContent: data.bodyContent,
        },
      });
      return reply.code(502).send({
        error: err instanceof Error ? err.message : 'Request failed',
      });
    }
  });
}
