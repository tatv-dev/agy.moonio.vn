import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { logAudit, requireDbAccess } from '../auth/session.js';
import { dbSessionManager } from './connection.js';
import {
  createDbConnection,
  deleteDbConnection,
  duplicateDbConnection,
  getDbConnectionWithSecrets,
  listDbConnections,
  updateDbConnection,
} from './store.js';

const CF_HOSTNAME_RE = /^[a-zA-Z0-9.-]{1,253}$/;

const ConnectionPayloadSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(120),
    engine: z.enum(['mysql', 'postgres', 'mongodb']).default('mysql'),
    connectionType: z.enum(['direct', 'cloudflare', 'ssh_tunnel']).default('direct'),
    host: z.string().trim().max(253).default('127.0.0.1'),
    port: z.coerce.number().int().min(1).max(65535).default(3306),
    cfHostname: z.string().trim().max(253).default(''),
    sshServerId: z.string().trim().max(64).nullable().optional(),
    dbUser: z.string().trim().max(64).default(''),
    password: z.string().max(1024).optional(),
    defaultDatabase: z.string().trim().max(128).default(''),
    useSsl: z.boolean().default(false),
    colorToken: z.enum(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8']).default('c3'),
    tags: z.array(z.string().trim().min(1).max(32)).max(20).default([]),
    description: z.string().trim().max(500).default(''),
  })
  .superRefine((val, ctx) => {
    if (val.engine !== 'mongodb' && !val.dbUser) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dbUser'],
        message: 'Database user is required',
      });
    }
    if (val.connectionType === 'cloudflare') {
      if (!val.cfHostname || !CF_HOSTNAME_RE.test(val.cfHostname)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['cfHostname'],
          message: 'Valid Cloudflare Tunnel hostname is required (e.g. db-sm6115.moonio.vn)',
        });
      }
    } else if (val.connectionType === 'ssh_tunnel') {
      if (!val.sshServerId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['sshServerId'],
          message: 'Please select a saved SSH server for the tunnel',
        });
      }
    } else if (!val.host) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['host'],
        message: 'Host / IP is required',
      });
    }
  });

export async function registerDbManagerRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/db/connections', { preHandler: requireDbAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { connections: listDbConnections(req.authUser!.id) };
  });

  app.post('/api/db/connections', { preHandler: requireDbAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = ConnectionPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid database connection payload' });
    }
    const connection = createDbConnection(req.authUser!.id, parsed.data);
    logAudit(req.authUser!.id, 'db.connection_create', connection.name, req.ip);
    return { connection };
  });

  app.put('/api/db/connections/:id', { preHandler: requireDbAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    const parsed = ConnectionPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid database connection payload' });
    }
    const connection = updateDbConnection(req.authUser!.id, id, parsed.data);
    if (!connection) return reply.code(404).send({ error: 'Database connection not found' });
    logAudit(req.authUser!.id, 'db.connection_update', connection.name, req.ip);
    return { connection };
  });

  app.post('/api/db/connections/:id/duplicate', { preHandler: requireDbAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    const connection = duplicateDbConnection(req.authUser!.id, id);
    if (!connection) return reply.code(404).send({ error: 'Database connection not found' });
    return { connection };
  });

  app.delete('/api/db/connections/:id', { preHandler: requireDbAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    if (!deleteDbConnection(req.authUser!.id, id)) {
      return reply.code(404).send({ error: 'Database connection not found' });
    }
    logAudit(req.authUser!.id, 'db.connection_delete', id, req.ip);
    return { ok: true };
  });

  app.post('/api/db/connections/:id/test', { preHandler: requireDbAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    const conn = getDbConnectionWithSecrets(req.authUser!.id, id);
    if (!conn) return reply.code(404).send({ error: 'Database connection not found' });
    try {
      return await dbSessionManager.testConnection(req.authUser!.id, conn);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Database connection failed' });
    }
  });

  app.post('/api/db/connections/:id/open', { preHandler: requireDbAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    const conn = getDbConnectionWithSecrets(req.authUser!.id, id);
    if (!conn) return reply.code(404).send({ error: 'Database connection not found' });
    try {
      const opened = await dbSessionManager.open(req.authUser!.id, conn);
      logAudit(req.authUser!.id, 'db.session_open', conn.name, req.ip);
      return opened;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Failed to open database session' });
    }
  });

  app.post('/api/db/sessions/:sessionId/close', { preHandler: requireDbAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    await dbSessionManager.close(req.authUser!.id, sessionId);
    return { ok: true };
  });

  app.get('/api/db/sessions/:sessionId/databases', { preHandler: requireDbAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    try {
      return { databases: await dbSessionManager.listDatabases(req.authUser!.id, sessionId) };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Failed to list databases' });
    }
  });

  app.get('/api/db/sessions/:sessionId/tables', { preHandler: requireDbAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    const { database = '' } = req.query as { database?: string };
    if (!database) return reply.code(400).send({ error: 'database is required' });
    try {
      return { tables: await dbSessionManager.listTables(req.authUser!.id, sessionId, database) };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Failed to list tables' });
    }
  });

  app.get('/api/db/sessions/:sessionId/structure', { preHandler: requireDbAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    const { database = '', table = '' } = req.query as { database?: string; table?: string };
    if (!database || !table) return reply.code(400).send({ error: 'database and table are required' });
    try {
      return await dbSessionManager.getTableStructure(req.authUser!.id, sessionId, database, table);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Failed to load table structure' });
    }
  });

  app.get('/api/db/sessions/:sessionId/data', { preHandler: requireDbAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    const { database = '', table = '', page = '1', pageSize = '100', orderBy = '', orderDir = 'asc', where = '' } =
      req.query as Record<string, string | undefined>;
    if (!database || !table) return reply.code(400).send({ error: 'database and table are required' });
    try {
      return await dbSessionManager.getTableData(req.authUser!.id, sessionId, database, table, {
        page: Number(page) || 1,
        pageSize: Number(pageSize) || 100,
        orderBy: orderBy || undefined,
        orderDir: orderDir === 'desc' ? 'desc' : 'asc',
        where: where || undefined,
      });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Failed to load table data' });
    }
  });

  app.post('/api/db/sessions/:sessionId/rows/insert', { preHandler: requireDbAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    const parsed = z
      .object({
        database: z.string().min(1),
        table: z.string().min(1),
        values: z.record(z.unknown()),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid insert payload' });
    try {
      await dbSessionManager.insertRow(req.authUser!.id, sessionId, parsed.data.database, parsed.data.table, parsed.data.values);
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Insert failed' });
    }
  });

  app.post('/api/db/sessions/:sessionId/rows/update', { preHandler: requireDbAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    const parsed = z
      .object({
        database: z.string().min(1),
        table: z.string().min(1),
        primaryKeyValues: z.record(z.unknown()),
        changes: z.record(z.unknown()),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid update payload' });
    try {
      await dbSessionManager.updateRow(
        req.authUser!.id,
        sessionId,
        parsed.data.database,
        parsed.data.table,
        parsed.data.primaryKeyValues,
        parsed.data.changes,
      );
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Update failed' });
    }
  });

  app.post('/api/db/sessions/:sessionId/rows/delete', { preHandler: requireDbAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    const parsed = z
      .object({
        database: z.string().min(1),
        table: z.string().min(1),
        primaryKeyValues: z.record(z.unknown()),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid delete payload' });
    try {
      await dbSessionManager.deleteRow(
        req.authUser!.id,
        sessionId,
        parsed.data.database,
        parsed.data.table,
        parsed.data.primaryKeyValues,
      );
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Delete failed' });
    }
  });

  app.post('/api/db/sessions/:sessionId/query', { preHandler: requireDbAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    const parsed = z
      .object({
        database: z.string().default(''),
        sql: z.string().trim().min(1, 'SQL query is required').max(500_000),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid SQL query' });
    try {
      return await dbSessionManager.runQuery(req.authUser!.id, sessionId, parsed.data.database, parsed.data.sql);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Query failed' });
    }
  });
}
