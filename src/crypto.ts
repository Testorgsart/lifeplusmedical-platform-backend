// AES-256-GCM for bank details (refunds, rentals). Stored as iv(12) | tag(16) | ciphertext.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { env } from './env.js';
import { HttpError } from './lib.js';

export const Bank = z.object({
  accountName: z.string().trim().min(1),
  accountNumber: z.string().trim().regex(/^\d{6,20}$/, 'Digits only'),
  ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Check the IFSC'),
  bankName: z.string().trim().min(1),
});
export type Bank = z.infer<typeof Bank>;

function key() {
  if (!env.BANK_DETAILS_KEY) throw new HttpError(503, 'encryption_not_configured', 'BANK_DETAILS_KEY is not set on the server');
  return Buffer.from(env.BANK_DETAILS_KEY, 'hex');
}
export const encrypt = (data: unknown) => {
  const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(data), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
};
export const decrypt = (buf: Buffer) => {
  const d = createDecipheriv('aes-256-gcm', key(), buf.subarray(0, 12)); d.setAuthTag(buf.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8')) as Bank;
};
