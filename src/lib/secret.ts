import { timingSafeEqual } from 'node:crypto';

/** Constant-time comparison (the length may leak, not the content). */
export function sameSecret(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
