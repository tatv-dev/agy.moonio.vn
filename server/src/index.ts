import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { config } from './config.js';
import { closeDb, getDb } from './db/index.js';
import { registerAuthRoutes } from './auth/routes.js';
import { registerProjectRoutes } from './projects/routes.js';
import { registerGithubRoutes } from './projects/github.js';
import { registerAgentRoutes } from './antigravity/agent-routes.js';
import { registerSystemRoutes } from './system/routes.js';
import { registerSkillRoutes } from './skills/routes.js';
import { registerLocalGitSkillRoutes } from './local/git-skill.js';
import { registerAgyAuthRoutes, stopAgyAuthProcess } from './antigravity/auth-helper.js';
import { attachWebSocketServer } from './antigravity/ws-handler.js';
import { registerCodexRoutes } from './codex/routes.js';
import { stopCodex } from './codex/provider.js';
import { registerSshRoutes } from './ssh/routes.js';
import { registerDbManagerRoutes } from './db-manager/routes.js';
import { dbSessionManager } from './db-manager/connection.js';
import { registerRestClientRoutes } from './rest-client/routes.js';
import { registerExternalProviderRoutes } from './external/routes.js';
import { externalManager } from './external/runtime.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  // Initialize encrypted SQLite database on startup
  getDb();

  const app = Fastify({
    logger: {
      level: config.isProd ? 'info' : 'warn',
    },
    trustProxy: config.trustProxy,
  });

  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: false, // Monaco & xterm load inline styles/workers
  });
  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
  });

  await registerAuthRoutes(app);
  await registerProjectRoutes(app);
  await registerGithubRoutes(app);
  await registerAgentRoutes(app);
  await registerAgyAuthRoutes(app);
  await registerSystemRoutes(app);
  await registerSkillRoutes(app);
  await registerLocalGitSkillRoutes(app);
  registerCodexRoutes(app);
  await registerSshRoutes(app);
  await registerDbManagerRoutes(app);
  await registerRestClientRoutes(app);
  await registerExternalProviderRoutes(app);

  // Health endpoint (public minimal)
  app.get('/api/health', async () => ({ ok: true }));

  // Serve built client static files in production
  const clientDist = path.resolve(__dirname, '../../client/dist');
  if (fs.existsSync(clientDist)) {
    await app.register(fastifyStatic, {
      root: clientDist,
      prefix: '/',
      wildcard: false,
    });

    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/ws/')) {
        return reply.code(404).send({ error: 'Not found' });
      }
      return reply.sendFile('index.html');
    });
  }

  const cleanupWs = attachWebSocketServer(app);

  const shutdown = async () => {
    stopAgyAuthProcess();
    stopCodex();
    externalManager.stopAll();
    dbSessionManager.stopAll();
    cleanupWs();
    await app.close();
    closeDb();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ host: config.host, port: config.port });
  console.log(`AGY Control server listening on http://${config.host}:${config.port}`);
}

main().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
