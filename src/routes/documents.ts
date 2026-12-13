// Signed physical forms (rental / sleep study / sales). Raw-body upload keeps this dependency-free:
// PUT /api/documents?subjectType=..&subjectId=..&kind=..&filename=..  with the file as the request body.
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requirePermission } from '../auth/session.js';
import { db, schema } from '../db/index.js';
import { andAll, audit, ErrorBody, HttpError, Id, inBranch, notFound } from '../lib.js';

const { documents, rentals, sales, sleepStudies, users } = schema;

/** Required physical forms per record type (from the operations brief). */
export const DOC_KINDS = {
  rental: ['rental_agreement', 'rental_consent'],
  sleep_study: ['sleep_study_agreement', 'sleep_study_form'],
  sale: ['sales_form', 'sales_consent'],
} as const;
const SUBJECTS = ['rental', 'sleep_study', 'sale'] as const;
const TABLES = { rental: rentals, sleep_study: sleepStudies, sale: sales } as const;
const MIMES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic'];
const MAX_BYTES = 10 * 1024 * 1024;

/** Which required kinds are already uploaded, for a batch of records (used by the list screens). */
export async function docKinds(subjectType: (typeof SUBJECTS)[number], ids: string[]) {
  const out = new Map<string, string[]>();
  if (!ids.length) return out;
  const rows = await db.select({ id: documents.subjectId, kind: documents.kind }).from(documents).where(and(eq(documents.subjectType, subjectType), inArray(documents.subjectId, ids)));
  for (const x of rows) out.set(x.id, [...(out.get(x.id) ?? []), x.kind]);
  return out;
}

const DocOut = z.object({ id: z.uuid(), kind: z.string(), filename: z.string(), mime: z.string(), size: z.number(), uploadedByName: z.string().nullable(), uploadedAt: z.string() });

export default function documentRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  app.addContentTypeParser(MIMES, { parseAs: 'buffer', bodyLimit: MAX_BYTES }, (_req, body, done) => done(null, body));
  const tags = ['documents'];
  const Subject = z.object({ subjectType: z.enum(SUBJECTS), subjectId: z.uuid() });

  async function ownSubject(type: (typeof SUBJECTS)[number], id: string, user: Parameters<typeof inBranch>[1]) {
    const t = TABLES[type];
    const [s] = await db.select({ patientId: t.patientId, branch: t.branch }).from(t).where(andAll(eq(t.id, id), inBranch(t.branch, user)));
    if (!s) throw notFound();
    return s;
  }

  r.put('/api/documents', {
    preHandler: requirePermission('documents:upload'),
    schema: { tags, querystring: Subject.extend({ kind: z.string(), filename: z.string().trim().min(1).max(200) }), response: { 201: DocOut, 400: ErrorBody, 404: ErrorBody, 413: ErrorBody } },
  }, async (req, reply) => {
    const q = req.query;
    if (!(DOC_KINDS[q.subjectType] as readonly string[]).includes(q.kind)) throw new HttpError(400, 'bad_kind', `Not a document for a ${q.subjectType.replace('_', ' ')}`);
    const body = req.body as Buffer | undefined;
    if (!Buffer.isBuffer(body) || !body.length) throw new HttpError(400, 'file_required', 'Choose a PDF or image file');
    const subject = await ownSubject(q.subjectType, q.subjectId, req.user!);
    const mime = String(req.headers['content-type']).split(';')[0];
    const v = { filename: q.filename.replace(/[\\/]/g, '_'), mime, size: body.length, data: body, uploadedBy: req.user!.id, updatedAt: new Date() };
    const [d] = await db.insert(documents).values({ subjectType: q.subjectType, subjectId: q.subjectId, kind: q.kind, ...subject, ...v })
      .onConflictDoUpdate({ target: [documents.subjectType, documents.subjectId, documents.kind], set: v }).returning({ id: documents.id });
    await audit(req.user!.id, 'create', 'document', d.id, { subjectType: q.subjectType, subjectId: q.subjectId, kind: q.kind, filename: v.filename, size: v.size });
    return reply.code(201).send({ id: d.id, kind: q.kind, filename: v.filename, mime, size: v.size, uploadedByName: req.user!.name, uploadedAt: v.updatedAt.toISOString() });
  });

  r.get('/api/documents', { preHandler: requirePermission('documents:read'), schema: { tags, querystring: Subject, response: { 200: z.object({ items: z.array(DocOut) }), 404: ErrorBody } } }, async (req) => {
    await ownSubject(req.query.subjectType, req.query.subjectId, req.user!);
    const rows = await db.select({ d: { id: documents.id, kind: documents.kind, filename: documents.filename, mime: documents.mime, size: documents.size, at: documents.updatedAt }, by: users.name })
      .from(documents).leftJoin(users, eq(users.id, documents.uploadedBy)).where(and(eq(documents.subjectType, req.query.subjectType), eq(documents.subjectId, req.query.subjectId)));
    return { items: rows.map(({ d, by }) => ({ id: d.id, kind: d.kind, filename: d.filename, mime: d.mime, size: d.size, uploadedByName: by, uploadedAt: d.at.toISOString() })) };
  });

  // File bytes. Branch-scoped like everything else; served inert (no sniffing, sandboxed).
  r.get('/api/documents/:id/file', { preHandler: requirePermission('documents:read'), schema: { tags, params: Id } }, async (req, reply) => {
    const [d] = await db.select().from(documents).where(andAll(eq(documents.id, req.params.id), inBranch(documents.branch, req.user!)));
    if (!d) throw notFound();
    return reply.header('content-type', d.mime).header('content-disposition', `inline; filename="${encodeURIComponent(d.filename)}"`)
      .header('x-content-type-options', 'nosniff').header('content-security-policy', 'sandbox').header('cache-control', 'private, max-age=0').send(d.data);
  });
}
