import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import staticFiles from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyError } from 'fastify';
import { aiRoutes } from './ai.ts';
import { assetRoutes } from './assets.ts';
import { authRoutes } from './auth.ts';
import { config } from './config.ts';
import { HttpError, sendError } from './http.ts';
import { goWildRoutes } from './gowild.ts';
import { mcpRoutes } from './mcp.ts';
import { moveRoutes } from './moves.ts';
import { notificationRoutes } from './notify.ts';
import { opsRoutes } from './ops.ts';
import { spaceRoutes } from './spaces.ts';
import { syncRoutes } from './sync.ts';
import { workspaceRoutes } from './workspaces.ts';

export async function buildApp() {
  const app = Fastify({
    logger: {
      level: config.logLevel,
      // Never log tokens passed in the query string (WebSocket, asset URLs).
      serializers: {
        req: (req) => ({
          method: req.method,
          url: String(req.url).replace(/([?&](?:token|apiKey|x-api-key)=)[^&]+/gi, '$1***'),
          remoteAddress: req.ip,
        }),
      },
    },
    trustProxy: config.trustProxy === 'true' ? true : config.trustProxy === 'false' ? false : config.trustProxy,
    bodyLimit: 8 * 1024 * 1024,
  });

  await app.register(cors, {
    origin: config.corsOrigins.includes('*') ? true : config.corsOrigins,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Space-Id', 'X-Asset-Name', 'User-Agent', 'Mcp-Session-Id', 'Mcp-Protocol-Version', 'If-None-Match'],
    exposedHeaders: ['ETag', 'Mcp-Session-Id'],
    maxAge: 86400,
  });
  await app.register(rateLimit, { global: false });
  await app.register(websocket, { options: { maxPayload: 32 * 1024 * 1024 } });

  app.setErrorHandler((err: FastifyError | HttpError, req, reply) => {
    if (err instanceof HttpError) return sendError(reply, err);
    const status = (err as FastifyError).statusCode ?? 500;
    if (status === 429) return reply.code(429).send({ error: 'rate_limited' });
    if (status === 413) return reply.code(413).send({ error: 'too_large' });
    if (status >= 400 && status < 500) return reply.code(status).send({ error: 'invalid', detail: err.message });
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ error: 'internal' });
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'not_found' }));

  await app.register(opsRoutes);
  await app.register(authRoutes);
  await app.register(spaceRoutes);
  await app.register(workspaceRoutes);
  await app.register(notificationRoutes);
  await app.register(aiRoutes);
  await app.register(syncRoutes);
  await app.register(moveRoutes);
  await app.register(assetRoutes);
  await app.register(goWildRoutes);
  await app.register((await import('./roblox/routes.ts')).robloxRoutes);
  await app.register(mcpRoutes);
  if (config.webDir) {
    await app.register(staticFiles, { root: config.webDir, wildcard: false, index: false });
    app.get('/', async (_req, reply) => reply.header('Cache-Control', 'no-cache').sendFile('index.html'));
  }
  return app;
}
