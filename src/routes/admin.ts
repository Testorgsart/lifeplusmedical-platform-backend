import { and, count, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ALL_PERMISSIONS, PERMISSIONS } from '../auth/permissions.js';
import { hashPassword, requirePermission } from '../auth/session.js';
import { db, schema } from '../db/index.js';
import { audit, BranchEnum, ErrorBody, HttpError, Id, listOf, notFound, offsetOf, Page, requireAny } from '../lib.js';

const { users, roles, userRoles, sessions, auditLog } = schema;
const Password = z.string().min(8).max(200);
const Perms = z.array(z.enum(ALL_PERMISSIONS as [string, ...string[]]));

const UserOut = z.object({
  id: z.uuid(), name: z.string(), username: z.string(), branch: BranchEnum.nullable(), active: z.boolean(),
  roles: z.array(z.object({ id: z.uuid(), name: z.string() })),
});
const RoleOut = z.object({ id: z.uuid(), name: z.string(), permissions: z.array(z.string()), userCount: z.number() });

async function userOut(id: string) {
  const rows = await db.select({ u: users, r: { id: roles.id, name: roles.name } }).from(users)
    .leftJoin(userRoles, eq(userRoles.userId, users.id)).leftJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(users.id, id));
  if (!rows.length) throw notFound();
  const u = rows[0].u;
  return { id: u.id, name: u.name, username: u.username, branch: u.branch, active: u.active, roles: rows.flatMap((x) => (x.r?.id ? [x.r] : [])) };
}
const setRoles = async (userId: string, roleIds: string[]) => {
  await db.delete(userRoles).where(eq(userRoles.userId, userId));
  if (roleIds.length) await db.insert(userRoles).values(roleIds.map((roleId) => ({ userId, roleId })));
};
const checkRoleIds = async (ids: string[]) => {
  if (!ids.length) return;
  const found = await db.select({ id: roles.id }).from(roles).where(inArray(roles.id, ids));
  if (found.length !== new Set(ids).size) throw new HttpError(400, 'unknown_role', 'Unknown role');
};

export default function adminRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['admin'];

  // ---- users ----
  r.get('/api/admin/users', {
    preHandler: requirePermission('admin:users'),
    schema: { tags, response: { 200: z.object({ items: z.array(UserOut) }) } },
  }, async () => {
    const all = await db.select().from(users).orderBy(users.name);
    const links = await db.select({ userId: userRoles.userId, id: roles.id, name: roles.name }).from(userRoles).innerJoin(roles, eq(roles.id, userRoles.roleId));
    return { items: all.map((u) => ({ id: u.id, name: u.name, username: u.username, branch: u.branch, active: u.active,
      roles: links.filter((l) => l.userId === u.id).map((l) => ({ id: l.id, name: l.name })) })) };
  });

  r.post('/api/admin/users', {
    preHandler: requirePermission('admin:users'),
    schema: {
      tags,
      body: z.object({ name: z.string().min(1), username: z.string().min(3).toLowerCase(), password: Password, branch: BranchEnum.nullable().default(null), roleIds: z.array(z.uuid()).default([]) }),
      response: { 201: UserOut, 409: ErrorBody },
    },
  }, async (req, reply) => {
    const b = req.body;
    await checkRoleIds(b.roleIds);
    const [dup] = await db.select({ id: users.id }).from(users).where(eq(users.username, b.username));
    if (dup) throw new HttpError(409, 'username_taken', 'Username already exists');
    const [u] = await db.insert(users).values({ name: b.name, username: b.username, branch: b.branch, passwordHash: await hashPassword(b.password) }).returning();
    await setRoles(u.id, b.roleIds);
    await audit(req.user!.id, 'create', 'user', u.id, { username: b.username, branch: b.branch, roleIds: b.roleIds });
    return reply.code(201).send(await userOut(u.id));
  });

  r.patch('/api/admin/users/:id', {
    preHandler: requirePermission('admin:users'),
    schema: {
      tags, params: Id,
      body: z.object({ name: z.string().min(1).optional(), branch: BranchEnum.nullable().optional(), active: z.boolean().optional(), roleIds: z.array(z.uuid()).optional() }),
      response: { 200: UserOut, 404: ErrorBody },
    },
  }, async (req) => {
    const { roleIds, ...patch } = req.body;
    if (req.params.id === req.user!.id && patch.active === false) throw new HttpError(409, 'self_deactivate', 'You cannot deactivate yourself');
    if (roleIds) await checkRoleIds(roleIds);
    await userOut(req.params.id); // 404 if missing
    if (Object.keys(patch).length) await db.update(users).set(patch).where(eq(users.id, req.params.id));
    if (roleIds) await setRoles(req.params.id, roleIds);
    if (patch.active === false) await db.delete(sessions).where(eq(sessions.userId, req.params.id)); // revoke instantly
    await audit(req.user!.id, 'update', 'user', req.params.id, req.body);
    return userOut(req.params.id);
  });

  r.post('/api/admin/users/:id/reset-password', {
    preHandler: requirePermission('admin:users'),
    schema: { tags, params: Id, body: z.object({ password: Password }), response: { 204: z.null(), 404: ErrorBody } },
  }, async (req, reply) => {
    await userOut(req.params.id);
    await db.update(users).set({ passwordHash: await hashPassword(req.body.password), failedLogins: 0, lockedUntil: null }).where(eq(users.id, req.params.id));
    await db.delete(sessions).where(eq(sessions.userId, req.params.id));
    await audit(req.user!.id, 'update', 'user', req.params.id, { passwordReset: true });
    return reply.code(204).send(null);
  });

  // ---- roles ----
  const rolesWithCounts = async (id?: string) => {
    const rows = await db.select({ r: roles, n: count(userRoles.userId) }).from(roles)
      .leftJoin(userRoles, eq(userRoles.roleId, roles.id)).where(id ? eq(roles.id, id) : undefined).groupBy(roles.id).orderBy(roles.name);
    return rows.map(({ r: x, n }) => ({ id: x.id, name: x.name, permissions: x.permissions, userCount: n }));
  };

  r.get('/api/admin/roles', {
    preHandler: requireAny('admin:roles', 'admin:users'), // the user form needs the role list
    schema: { tags, response: { 200: z.object({ items: z.array(RoleOut) }) } },
  }, async () => ({ items: await rolesWithCounts() }));

  r.post('/api/admin/roles', {
    preHandler: requirePermission('admin:roles'),
    schema: { tags, body: z.object({ name: z.string().min(1), permissions: Perms.default([]) }), response: { 201: RoleOut, 409: ErrorBody } },
  }, async (req, reply) => {
    const [dup] = await db.select({ id: roles.id }).from(roles).where(eq(roles.name, req.body.name));
    if (dup) throw new HttpError(409, 'role_exists', 'Role name already exists');
    const [row] = await db.insert(roles).values(req.body).returning();
    await audit(req.user!.id, 'create', 'role', row.id, req.body);
    return reply.code(201).send((await rolesWithCounts(row.id))[0]);
  });

  r.patch('/api/admin/roles/:id', {
    preHandler: requirePermission('admin:roles'),
    schema: { tags, params: Id, body: z.object({ name: z.string().min(1).optional(), permissions: Perms.optional() }), response: { 200: RoleOut, 404: ErrorBody } },
  }, async (req) => {
    const [row] = await db.update(roles).set(req.body).where(eq(roles.id, req.params.id)).returning();
    if (!row) throw notFound();
    await audit(req.user!.id, 'update', 'role', row.id, req.body);
    return (await rolesWithCounts(row.id))[0];
  });

  r.get('/api/admin/permissions', {
    preHandler: requirePermission('admin:roles'),
    schema: { tags, response: { 200: z.object({ groups: z.array(z.object({ interface: z.string(), permissions: z.array(z.string()) })) }) } },
  }, async () => ({ groups: Object.entries(PERMISSIONS).map(([i, p]) => ({ interface: i, permissions: [...p] })) }));

  // ---- audit log ----
  r.get('/api/admin/audit-log', {
    preHandler: requirePermission('admin:audit'),
    schema: {
      tags,
      querystring: Page.extend({ action: z.string().optional(), entity: z.string().optional(), userId: z.uuid().optional() }),
      response: { 200: listOf(z.object({ id: z.uuid(), at: z.string(), userId: z.uuid().nullable(), userName: z.string().nullable(), action: z.string(), entity: z.string(), entityId: z.string().nullable(), diff: z.unknown() })) },
    },
  }, async (req) => {
    const q = req.query;
    const where = and(q.action ? eq(auditLog.action, q.action) : undefined, q.entity ? eq(auditLog.entity, q.entity) : undefined, q.userId ? eq(auditLog.userId, q.userId) : undefined);
    const rows = await db.select({ a: auditLog, userName: users.name }).from(auditLog).leftJoin(users, eq(users.id, auditLog.userId))
      .where(where).orderBy(desc(auditLog.at)).limit(q.pageSize).offset(offsetOf(q));
    const [{ n }] = await db.select({ n: count() }).from(auditLog).where(where);
    return { total: n, items: rows.map(({ a, userName }) => ({ id: a.id, at: a.at.toISOString(), userId: a.userId, userName, action: a.action, entity: a.entity, entityId: a.entityId, diff: a.diff })) };
  });
}
