// Seeds default roles and one admin user. Idempotent. Fake/dev data only, never real patient data.
// ADMIN_USERNAME / ADMIN_PASSWORD come from env.
import { eq } from 'drizzle-orm';
import { DEFAULT_ROLES } from '../src/auth/permissions.js';
import { hashPassword } from '../src/auth/session.js';
import { db, schema, sql } from '../src/db/index.js';

for (const [name, permissions] of Object.entries(DEFAULT_ROLES)) {
  await db.insert(schema.roles).values({ name, permissions }).onConflictDoNothing();
}

const username = process.env.ADMIN_USERNAME;
const password = process.env.ADMIN_PASSWORD;
if (username && password) {
  const [u] = await db.insert(schema.users)
    .values({ name: 'Admin', username, passwordHash: await hashPassword(password) })
    .onConflictDoNothing().returning();
  if (u) {
    const [cxo] = await db.select().from(schema.roles).where(eq(schema.roles.name, 'Head / CXO'));
    await db.insert(schema.userRoles).values({ userId: u.id, roleId: cxo.id });
  }
  console.log(u ? `admin '${username}' created` : `admin '${username}' already exists`);
}
await sql.end();
