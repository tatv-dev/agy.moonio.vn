import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { logAudit, requireAdmin, requireAuth } from '../auth/session.js';
import {
  EXTERNAL_PRESETS,
  createExternalProvider,
  deleteExternalProvider,
  fetchProviderModels,
  getExternalProviderWithSecret,
  listExternalCatalogModels,
  listExternalProviders,
  testProviderConnection,
  updateExternalProvider,
} from './store.js';
import { listOpenCodeModels } from '../orchestration/opencode-worker.js';

const ApiFormatSchema = z.enum(['openai-compatible', 'anthropic-messages']);

const CreateProviderSchema = z.object({
  name: z.string().trim().min(1).max(60),
  preset: z.string().trim().max(40).optional().default('custom'),
  apiFormat: ApiFormatSchema,
  baseUrl: z.string().trim().min(1).max(512),
  apiKey: z.string().trim().max(1024).optional().default(''),
  models: z.array(z.string().trim().min(1).max(200)).min(1).max(50),
  enabled: z.boolean().optional().default(true),
});

const UpdateProviderSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  preset: z.string().trim().max(40).optional(),
  apiFormat: ApiFormatSchema.optional(),
  baseUrl: z.string().trim().min(1).max(512).optional(),
  apiKey: z.string().trim().max(1024).optional(),
  models: z.array(z.string().trim().min(1).max(200)).min(1).max(50).optional(),
  enabled: z.boolean().optional(),
});

const FetchModelsSchema = z.object({
  providerId: z.string().min(1).optional(),
  baseUrl: z.string().trim().min(1).max(512),
  apiFormat: ApiFormatSchema,
  apiKey: z.string().trim().max(1024).optional().default(''),
});

const TestProviderSchema = z.object({
  providerId: z.string().min(1).optional(),
  baseUrl: z.string().trim().min(1).max(512),
  apiFormat: ApiFormatSchema,
  apiKey: z.string().trim().max(1024).optional().default(''),
  modelId: z.string().trim().min(1).max(200),
});

export async function registerExternalProviderRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/external/models', { preHandler: requireAuth }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { models: listExternalCatalogModels() };
  });

  app.get('/api/opencode/models', { preHandler: requireAuth }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const refresh = (req.query as { refresh?: string } | undefined)?.refresh === '1';
    const models = await listOpenCodeModels(refresh).catch(() => []);
    return {
      models: models.map((m) => ({
        id: m.modelId,
        name: m.name,
        modelId: m.modelId,
      })),
    };
  });

  app.get('/api/external/providers', { preHandler: requireAdmin }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { providers: listExternalProviders(), presets: EXTERNAL_PRESETS };
  });

  app.post('/api/external/providers', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = CreateProviderSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid provider payload' });
    }
    try {
      const provider = createExternalProvider(parsed.data);
      logAudit(req.authUser!.id, 'external_provider_create', provider.name, req.ip);
      return { provider };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not create provider.' });
    }
  });

  app.put('/api/external/providers/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = UpdateProviderSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid provider payload' });
    }
    try {
      const provider = updateExternalProvider(id, parsed.data);
      if (!provider) return reply.code(404).send({ error: 'Provider not found.' });
      logAudit(req.authUser!.id, 'external_provider_update', provider.name, req.ip);
      return { provider };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not update provider.' });
    }
  });

  app.delete('/api/external/providers/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = getExternalProviderWithSecret(id);
    if (!existing) return reply.code(404).send({ error: 'Provider not found.' });
    deleteExternalProvider(id);
    logAudit(req.authUser!.id, 'external_provider_delete', existing.name, req.ip);
    return { ok: true };
  });

  app.post('/api/external/providers/fetch-models', {
    preHandler: requireAdmin,
    config: { rateLimit: { max: 15, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const parsed = FetchModelsSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid request' });
    }
    let apiKey = parsed.data.apiKey;
    if (!apiKey && parsed.data.providerId) {
      apiKey = getExternalProviderWithSecret(parsed.data.providerId)?.apiKey ?? '';
    }
    try {
      const models = await fetchProviderModels({
        baseUrl: parsed.data.baseUrl,
        apiFormat: parsed.data.apiFormat,
        apiKey,
      });
      return { models };
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : 'Could not fetch models.' });
    }
  });

  app.post('/api/external/providers/test', {
    preHandler: requireAdmin,
    config: { rateLimit: { max: 15, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const parsed = TestProviderSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid request' });
    }
    let apiKey = parsed.data.apiKey;
    if (!apiKey && parsed.data.providerId) {
      apiKey = getExternalProviderWithSecret(parsed.data.providerId)?.apiKey ?? '';
    }
    try {
      return await testProviderConnection({
        baseUrl: parsed.data.baseUrl,
        apiFormat: parsed.data.apiFormat,
        apiKey,
        modelId: parsed.data.modelId,
      });
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : 'Connection test failed.' });
    }
  });
}
