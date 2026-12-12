// Dev only: two fake branch users with a known password. Upserts, so re-running resets them. Fake data only.
import { eq } from 'drizzle-orm';
import { hashPassword } from '../src/auth/session.js';
import { db, schema, sql } from '../src/db/index.js';

const PASSWORD = process.env.TEST_PASSWORD ?? 'Test@123';
const people = [
  { name: 'Priya (Udupi)', username: 'priya.udupi', branch: 'udupi', role: 'Operations executive' },
  { name: 'Ravi (Mangalore)', username: 'ravi.mangalore', branch: 'mangalore', role: 'Branch head' },
] as const;
for (const p of people) {
  const values = { name: p.name, username: p.username, branch: p.branch, passwordHash: await hashPassword(PASSWORD), active: true, failedLogins: 0, lockedUntil: null };
  const [u] = await db.insert(schema.users).values(values).onConflictDoUpdate({ target: schema.users.username, set: values }).returning();
  const [role] = await db.select().from(schema.roles).where(eq(schema.roles.name, p.role));
  await db.delete(schema.userRoles).where(eq(schema.userRoles.userId, u.id));
  await db.insert(schema.userRoles).values({ userId: u.id, roleId: role.id });
  console.log(`${p.username} -> ${p.role} (${p.branch})`);
}
await sql.end();
