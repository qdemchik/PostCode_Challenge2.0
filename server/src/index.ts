import Fastify from 'fastify';
import cors from '@fastify/cors';
import { createReadStream, existsSync, readdirSync } from 'node:fs';
import { initSession, restoreSession, persistSession, enableSessionAutosave } from './services/store.js';
import { preAssignContainers } from './services/assignment.js';
import { shipmentRoutes } from './routes/shipments.js';
import { containerRoutes } from './routes/containers.js';
import { waybillRoutes } from './routes/waybills.js';
import { printRoutes } from './routes/print.js';
import { demoRoutes } from './routes/demo.js';
import { reviewRoutes } from './routes/review.js';
import { tripRoutes } from './routes/trips.js';

const app = Fastify({ logger: true });

await app.register(cors, { origin: true });

await shipmentRoutes(app);
await containerRoutes(app);
await waybillRoutes(app);
await printRoutes(app);
await demoRoutes(app);
await reviewRoutes(app);
await tripRoutes(app);

app.get('/api/health', async () => ({ ok: true, service: 'outgoing-mail-mock' }));

const webRoot = new URL('../../web/dist/', import.meta.url);
const webIndex = new URL('index.html', webRoot);
if (existsSync(webIndex)) {
  const assetRoot = new URL('assets/', webRoot);
  const mediaTypes: Record<string, string> = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };
  for (const asset of readdirSync(assetRoot, { withFileTypes: true })) {
    const type = mediaTypes[asset.name.split('.').pop() ?? ''];
    if (!asset.isFile() || !type) continue;
    app.get(`/assets/${asset.name}`, (_, reply) => reply.type(type)
      .header('Cache-Control', 'public, max-age=31536000, immutable').send(createReadStream(new URL(asset.name, assetRoot))));
  }
  app.get('/', (_, reply) => reply.type('text/html; charset=utf-8').send(createReadStream(webIndex)));
  app.setNotFoundHandler((request, reply) => {
    const path = request.url.split('?')[0];
    if ((request.method === 'GET' || request.method === 'HEAD') &&
      !/^\/(api|assets)(\/|$)/.test(path) && request.headers.accept?.includes('text/html')) {
      return reply.type('text/html; charset=utf-8').send(createReadStream(webIndex));
    }
    return reply.code(404).send({ code: 'NOT_FOUND', message: 'Маршрут не найден.' });
  });
}

// bootstrap
const sessionPath = process.env.POSTCODE_SESSION_FILE;
const restored = restoreSession(sessionPath);
if (!restored) {
  initSession(false);
  const pre = preAssignContainers();
  console.log('[boot] Pre-assignment:', pre);
  persistSession(sessionPath);
} else {
  console.log('[boot] Restored previous session');
}
enableSessionAutosave(sessionPath);

const port = Number(process.env.PORT) || 3001;
app.listen({ port, host: '0.0.0.0' }).then(() => {
  console.log(`Mock API listening on http://localhost:${port}`);
});
