import 'dotenv/config';
import { z } from 'zod';

const Env = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().default('postgres://postgres:postgres@localhost:5432/lifeplus'),
  // Parent domain, e.g. ".lifeplus.example" so one login spans all subdomains. Empty in dev.
  COOKIE_DOMAIN: z.string().optional(),
  // Comma-separated browser origins allowed to make state-changing requests (CSRF guard).
  // 64 hex chars (openssl rand -hex 32). AES-256 key for refund bank details. Required in production.
  BANK_DETAILS_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
  ALLOWED_ORIGINS: z.string().default('http://localhost:5173,http://localhost:5174,http://localhost:5175,http://localhost:5176,http://localhost:5177'),
});

export const env = Env.parse(process.env);
export const isProd = env.NODE_ENV === 'production';
export const allowedOrigins = new Set(env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean));
