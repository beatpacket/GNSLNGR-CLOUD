import crypto from 'node:crypto';
import net from 'node:net';

export const SESSION_COOKIE_NAME = 'gunslinger_sid';
export const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function normalizeClientIp(rawIp: string | undefined): string | null {
  if (!rawIp) return null;
  const candidate = rawIp.split(',')[0]?.trim().replace(/^::ffff:/, '') || '';
  if (!candidate) return null;
  return net.isIP(candidate) ? candidate : null;
}
