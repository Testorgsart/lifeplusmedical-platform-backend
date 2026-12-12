// Small shared helpers for routes. Kept in one file on purpose.
import { and, eq, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Permission } from './auth/permissions.js';
import { branchScope, type SessionUser } from './auth/session.js';
import { db, schema } from './db/index.js';

export class HttpError extends Error {
  constructor(public statusCode: number, public errorCode: string, message = errorCode) {
    super(message);
  }
}
export const notFound = () => new HttpError(404, 'not_found');

export const BranchEnum = z.enum(['udupi', 'mangalore', 'shimoga']);
export type Branch = z.infer<typeof BranchEnum>;
export const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
export const Id = z.object({ id: z.uuid() });

/** Normalise an Indian mobile number to 10 digits, or null if it can't be one. */
export function normalizePhone(input: string): string | null {
  let d = input.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}
export const PhoneIn = z.string().transform((s, ctx) => {
  const p = normalizePhone(s);
  if (!p) ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit mobile number' });
  return p as string;
});

/** WHERE fragment limiting a query to the user's branch (undefined = All-branch user). */
export const inBranch = (col: PgColumn, user: SessionUser): SQL | undefined => {
  const b = branchScope(user);
  return b ? eq(col, b) : undefined;
};
export const andAll = (...c: (SQL | undefined)[]) => and(...c.filter(Boolean) as SQL[]);

/** Branch for a new row: the user's own, or (All-branch users) the one they sent. */
export function branchForCreate(user: SessionUser, sent?: Branch | null): Branch {
  const own = branchScope(user);
  if (own) {
    if (sent && sent !== own) throw new HttpError(403, 'forbidden', 'Cannot create in another branch');
    return own;
  }
  if (!sent) throw new HttpError(400, 'branch_required', 'Choose a branch');
  return sent;
}

export const Page = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export const offsetOf = (q: { page: number; pageSize: number }) => (q.page - 1) * q.pageSize;
export const listOf = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), total: z.number() });

export const audit = (userId: string, action: string, entity: string, entityId: string | null, diff?: unknown) =>
  db.insert(schema.auditLog).values({ userId, action, entity, entityId, diff: diff ?? null });

/** Today in Asia/Kolkata as YYYY-MM-DD. */
export const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

export const ErrorBody = z.object({
  error: z.string(), message: z.string().optional(),
  issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(), // present when error = 'validation'
});

/** preHandler: 401 if not logged in, 403 unless the user holds at least one of the permissions. */
export const requireAny = (...perms: Permission[]) => async (req: FastifyRequest, reply: FastifyReply) => {
  if (!req.user) return reply.code(401).send({ error: 'unauthenticated' });
  if (!perms.some((p) => req.user!.permissions.includes(p))) return reply.code(403).send({ error: 'forbidden', permission: perms.join('|') });
};
