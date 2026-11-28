import { createHash, randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { and, eq, gt } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { db, schema } from '../db/index.js';
import { allowedOrigins, env, isProd } from '../env.js';
import { interfacesFor, type Permission } from './permissions.js';

const COOKIE = 'lp_session';
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
const MAX_FAILED_LOGINS = 5;
const LOCK_MS = 15 * 60 * 1000;

export type SessionUser = {
  id: string;
  name: string;
  username: string;
  branch: 'udupi' | 'mangalore' | 'shimoga' | null;
  permissions: string[];
};

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

export const hashPassword = (pw: string) => hash(pw); // argon2id defaults
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

async function loadUser(userId: string): Promise<SessionUser | null> {
  const rows = await db
    .select({ u: schema.users, perms: schema.roles.permissions })
    .from(schema.users)
    .leftJoin(schema.userRoles, eq(schema.userRoles.userId, schema.users.id))
    .leftJoin(schema.roles, eq(schema.roles.id, schema.userRoles.roleId))
    .where(and(eq(schema.users.id, userId), eq(schema.users.active, true)));
  if (!rows.length) return null;
  const u = rows[0].u;
  const permissions = [...new Set(rows.flatMap((r) => r.perms ?? []))];
  return { id: u.id, name: u.name, username: u.username, branch: u.branch, permissions };
}

/** preHandler: 401 if not logged in, 403 if missing the permission. */
export const requirePermission = (p: Permission) => async (req: FastifyRequest, reply: FastifyReply) => {
  if (!req.user) return reply.code(401).send({ error: 'unauthenticated' });
  if (!req.user.permissions.includes(p)) return reply.code(403).send({ error: 'forbidden', permission: p });
};

/** Branch a query must be limited to, or null for All-branch users. Use on EVERY operational query. */
export const branchScope = (user: SessionUser) => user.branch;

const Me = z.object({
  id: z.string(),
  name: z.string(),
  username: z.string(),
  branch: z.enum(['udupi', 'mangalore', 'shimoga']).nullable(),
  permissions: z.array(z.string()),
  interfaces: z.array(z.string()),
});
const toMe = (u: SessionUser) => ({ ...u, interfaces: interfacesFor(u.permissions) });

export function registerAuth(app: FastifyInstance) {
  app.decorateRequest('user', null);

  app.addHook('onRequest', async (req, reply) => {
    // CSRF: browsers always send Origin on cross-site writes; reject unknown origins. SameSite=Lax covers the rest.
    const origin = req.headers.origin;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && origin && !allowedOrigins.has(origin)) {
      return reply.code(403).send({ error: 'bad_origin' });
    }
    const token = req.cookies[COOKIE];
    if (!token) return;
    const [s] = await db
      .select()
      .from(schema.sessions)
      .where(and(eq(schema.sessions.tokenHash, sha256(token)), gt(schema.sessions.expiresAt, new Date())));
    if (s) req.user = await loadUser(s.userId);
  });

  const r = app.withTypeProvider<ZodTypeProvider>();

  r.post('/api/auth/login', {
    schema: {
      tags: ['auth'],
      body: z.object({ username: z.string().min(1), password: z.string().min(1) }),
      response: { 200: Me, 401: z.object({ error: z.string() }), 423: z.object({ error: z.string() }) },
    },
  }, async (req, reply) => {
    const [u] = await db.select().from(schema.users).where(eq(schema.users.username, req.body.username));
    if (u?.lockedUntil && u.lockedUntil > new Date()) return reply.code(423).send({ error: 'locked' });
    if (!u || !u.active || !(await verify(u.passwordHash, req.body.password))) {
      if (u) {
        const failed = u.failedLogins + 1;
        await db.update(schema.users).set({
          failedLogins: failed >= MAX_FAILED_LOGINS ? 0 : failed,
          lockedUntil: failed >= MAX_FAILED_LOGINS ? new Date(Date.now() + LOCK_MS) : null,
        }).where(eq(schema.users.id, u.id));
      }
      return reply.code(401).send({ error: 'invalid_credentials' });
    }
    await db.update(schema.users).set({ failedLogins: 0, lockedUntil: null }).where(eq(schema.users.id, u.id));
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    await db.insert(schema.sessions).values({ tokenHash: sha256(token), userId: u.id, expiresAt });
    await db.insert(schema.auditLog).values({ userId: u.id, action: 'login', entity: 'session' });
    reply.setCookie(COOKIE, token, {
      httpOnly: true, secure: isProd, sameSite: 'lax', path: '/', expires: expiresAt,
      domain: env.COOKIE_DOMAIN || undefined,
    });
    return toMe((await loadUser(u.id))!);
  });

  r.post('/api/auth/logout', { schema: { tags: ['auth'], response: { 204: z.null() } } }, async (req, reply) => {
    const token = req.cookies[COOKIE];
    if (token) await db.delete(schema.sessions).where(eq(schema.sessions.tokenHash, sha256(token)));
    reply.clearCookie(COOKIE, { path: '/', domain: env.COOKIE_DOMAIN || undefined });
    return reply.code(204).send(null);
  });

  r.get('/api/auth/me', {
    schema: { tags: ['auth'], response: { 200: Me, 401: z.object({ error: z.string() }) } },
  }, async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'unauthenticated' });
    return toMe(req.user);
  });
}
