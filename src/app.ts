import fastifyCookie from '@fastify/cookie';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUI from '@fastify/swagger-ui';
import Fastify from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { z } from 'zod';
import { registerAuth } from './auth/session.js';
import adminRoutes from './routes/admin.js';
import customerRoutes from './routes/customers.js';
import dashboardRoutes from './routes/dashboard.js';
import documentRoutes from './routes/documents.js';
import leadRoutes from './routes/leads.js';
import moneyRoutes from './routes/money.js';
import refundRoutes from './routes/refunds.js';
import returnRoutes from './routes/returns.js';
import taskRoutes from './routes/tasks.js';

export async function buildApp() {
  // No PII in logs: Fastify's default request log has method/url/status only, never bodies.
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' }, trustProxy: true });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(fastifyCookie);
  await app.register(fastifySwagger, {
    openapi: { info: { title: 'Life Plus Medical Platform API', version: '0.1.0' }, servers: [{ url: '/' }] },
    transform: jsonSchemaTransform,
  });
  await app.register(fastifySwaggerUI, { routePrefix: '/api/docs' });

  // Error shapes promised in docs/api-conventions.md
  app.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send({ error: 'validation', issues: err.validation.map((v) => ({ path: v.instancePath, message: v.message })) });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: (err as { errorCode?: string }).errorCode ?? 'bad_request', message: (err as Error).message });
    req.log.error(err);
    return reply.code(500).send({ error: 'internal' });
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'not_found' }));

  registerAuth(app);
  adminRoutes(app);
  leadRoutes(app);
  customerRoutes(app);
  taskRoutes(app);
  moneyRoutes(app);
  refundRoutes(app);
  returnRoutes(app);
  documentRoutes(app);
  dashboardRoutes(app);

  app.withTypeProvider<ZodTypeProvider>().get('/api/health', {
    schema: { tags: ['system'], response: { 200: z.object({ ok: z.boolean() }) } },
  }, async () => ({ ok: true }));

  return app;
}
