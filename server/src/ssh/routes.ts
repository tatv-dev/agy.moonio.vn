import { posix as pathPosix } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { logAudit, requireSshAccess } from '../auth/session.js';
import { openSshConnection, sftpManager } from './connection.js';
import {
  createSshServer,
  deleteSshServer,
  duplicateSshServer,
  getSshServerWithSecrets,
  listSshServers,
  updateSshServer,
} from './store.js';

const CF_HOSTNAME_RE = /^[a-zA-Z0-9.-]{1,253}$/;

const ServerPayloadSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(120),
    connectionType: z.enum(['direct', 'cloudflare']).default('direct'),
    host: z.string().trim().max(253).default(''),
    port: z.coerce.number().int().min(1).max(65535).default(22),
    cfHostname: z.string().trim().max(253).default(''),
    sshUser: z.string().trim().min(1, 'SSH user is required').max(64),
    authMethod: z.enum(['key', 'password']).default('key'),
    colorToken: z.enum(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8']).default('c1'),
    tags: z.array(z.string().trim().min(1).max(32)).max(20).default([]),
    description: z.string().trim().max(500).default(''),
    password: z.string().max(1024).optional(),
    privateKey: z.string().max(64_000).optional(),
    passphrase: z.string().max(1024).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.connectionType === 'cloudflare') {
      if (!val.cfHostname || !CF_HOSTNAME_RE.test(val.cfHostname)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['cfHostname'],
          message: 'Valid Cloudflare Tunnel hostname is required (e.g. vps-sm6115.moonio.vn)',
        });
      }
    } else if (!val.host) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['host'],
        message: 'Host / IP is required for direct SSH',
      });
    }
  });

export async function registerSshRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/ssh/servers', { preHandler: requireSshAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { servers: listSshServers(req.authUser!.id) };
  });

  app.post('/api/ssh/servers', { preHandler: requireSshAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = ServerPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid SSH server payload' });
    }
    const server = createSshServer(req.authUser!.id, parsed.data);
    logAudit(req.authUser!.id, 'ssh.server_create', server.name, req.ip);
    return { server };
  });

  app.put('/api/ssh/servers/:id', { preHandler: requireSshAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    const parsed = ServerPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid SSH server payload' });
    }
    const server = updateSshServer(req.authUser!.id, id, parsed.data);
    if (!server) return reply.code(404).send({ error: 'SSH server not found' });
    logAudit(req.authUser!.id, 'ssh.server_update', server.name, req.ip);
    return { server };
  });

  app.post('/api/ssh/servers/:id/duplicate', { preHandler: requireSshAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    const server = duplicateSshServer(req.authUser!.id, id);
    if (!server) return reply.code(404).send({ error: 'SSH server not found' });
    return { server };
  });

  app.delete('/api/ssh/servers/:id', { preHandler: requireSshAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    if (!deleteSshServer(req.authUser!.id, id)) {
      return reply.code(404).send({ error: 'SSH server not found' });
    }
    logAudit(req.authUser!.id, 'ssh.server_delete', id, req.ip);
    return { ok: true };
  });

  app.post('/api/ssh/servers/:id/test', { preHandler: requireSshAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    const server = getSshServerWithSecrets(req.authUser!.id, id);
    if (!server) return reply.code(404).send({ error: 'SSH server not found' });

    const started = Date.now();
    try {
      const conn = await openSshConnection(server, 10_000, { retry: false });
      conn.close();
      return { ok: true, latencyMs: Date.now() - started };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'SSH connection failed',
      });
    }
  });

  app.post('/api/ssh/servers/:id/sftp/open', { preHandler: requireSshAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    const server = getSshServerWithSecrets(req.authUser!.id, id);
    if (!server) return reply.code(404).send({ error: 'SSH server not found' });
    try {
      const opened = await sftpManager.open(req.authUser!.id, server);
      logAudit(req.authUser!.id, 'ssh.sftp_open', server.name, req.ip);
      return opened;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Failed to open SFTP session' });
    }
  });

  app.post('/api/ssh/sftp/:sessionId/close', { preHandler: requireSshAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    sftpManager.close(req.authUser!.id, sessionId);
    return { ok: true };
  });

  app.get('/api/ssh/sftp/:sessionId/list', { preHandler: requireSshAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    const { path: dirPath = '/' } = req.query as { path?: string };
    try {
      return await sftpManager.list(req.authUser!.id, sessionId, dirPath);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not list directory' });
    }
  });

  app.post('/api/ssh/sftp/:sessionId/mkdir', { preHandler: requireSshAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    const parsed = z.object({ path: z.string().trim().min(1).max(2048) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Valid path is required' });
    try {
      await sftpManager.mkdir(req.authUser!.id, sessionId, parsed.data.path);
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not create directory' });
    }
  });

  app.post('/api/ssh/sftp/:sessionId/rename', { preHandler: requireSshAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    const parsed = z
      .object({
        oldPath: z.string().trim().min(1).max(2048),
        newPath: z.string().trim().min(1).max(2048),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'oldPath and newPath are required' });
    try {
      await sftpManager.rename(req.authUser!.id, sessionId, parsed.data.oldPath, parsed.data.newPath);
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not rename item' });
    }
  });

  app.post('/api/ssh/sftp/:sessionId/delete', { preHandler: requireSshAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    const parsed = z
      .object({
        path: z.string().trim().min(1).max(2048),
        isDir: z.boolean().default(false),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'path is required' });
    try {
      await sftpManager.remove(req.authUser!.id, sessionId, parsed.data.path, parsed.data.isDir);
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not delete item' });
    }
  });

  app.get('/api/ssh/sftp/:sessionId/read', { preHandler: requireSshAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    const { path: filePath = '' } = req.query as { path?: string };
    if (!filePath) return reply.code(400).send({ error: 'path is required' });
    try {
      const content = await sftpManager.readText(req.authUser!.id, sessionId, filePath);
      return { content };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not read file' });
    }
  });

  app.put('/api/ssh/sftp/:sessionId/write', {
    preHandler: requireSshAccess,
    bodyLimit: 3 * 1024 * 1024,
  }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    const parsed = z
      .object({
        path: z.string().trim().min(1).max(2048),
        content: z.string(),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'path and content are required' });
    try {
      await sftpManager.writeText(req.authUser!.id, sessionId, parsed.data.path, parsed.data.content);
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not save file' });
    }
  });

  app.get('/api/ssh/sftp/:sessionId/download', { preHandler: requireSshAccess }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    const { path: filePath = '' } = req.query as { path?: string };
    if (!filePath) return reply.code(400).send({ error: 'path is required' });
    try {
      const buf = await sftpManager.readBuffer(req.authUser!.id, sessionId, filePath);
      const safeName = pathPosix.basename(filePath).replace(/["\r\n\\]/g, '_') || 'download';
      reply.header('Content-Type', 'application/octet-stream');
      reply.header('Content-Disposition', `attachment; filename="${safeName}"`);
      return reply.send(buf);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not download file' });
    }
  });

  app.post('/api/ssh/sftp/:sessionId/upload', {
    preHandler: requireSshAccess,
    bodyLimit: 36 * 1024 * 1024,
  }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { sessionId } = req.params as { sessionId: string };
    const parsed = z
      .object({
        dirPath: z.string().trim().min(1).max(2048),
        filename: z.string().trim().min(1).max(255),
        contentBase64: z.string(),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'dirPath, filename, and contentBase64 are required' });
    try {
      const buf = Buffer.from(parsed.data.contentBase64, 'base64');
      await sftpManager.writeBuffer(req.authUser!.id, sessionId, parsed.data.dirPath, parsed.data.filename, buf);
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not upload file' });
    }
  });
}
