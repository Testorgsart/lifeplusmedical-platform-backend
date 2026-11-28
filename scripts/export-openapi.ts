// Writes openapi.json at the repo root. Interface repos generate their typed client from it.
// Run after any route/schema change and commit the result: `pnpm openapi`.
import { writeFileSync } from 'node:fs';
import { buildApp } from '../src/app.js';
import { sql } from '../src/db/index.js';

const app = await buildApp();
await app.ready();
writeFileSync('openapi.json', JSON.stringify(app.swagger(), null, 2) + '\n');
await app.close();
await sql.end();
console.log('openapi.json written');
