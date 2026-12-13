import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  checkLoginRateLimit,
  recordLoginFailure,
  resetLoginRateLimit,
} from '../backend/src/infrastructure/auth/login-rate-limit.ts';
import { hashPassword, verifyPassword } from '../backend/src/infrastructure/auth/password.ts';
import {
  generateSessionToken,
  hashSessionToken,
  normalizeClientIp,
} from '../backend/src/infrastructure/auth/session.ts';

describe('Auth cryptographic & rate-limit primitives', () => {
  it('hashes passwords with unique salts via scrypt and verifies accurately', async () => {
    const hash1 = await hashPassword('Gunslinger!2026');
    const hash2 = await hashPassword('Gunslinger!2026');
    assert.notEqual(hash1, hash2);
    assert.ok(hash1.startsWith('scrypt$'));

    assert.equal(await verifyPassword('Gunslinger!2026', hash1), true);
    assert.equal(await verifyPassword('WrongPassword', hash1), false);
    assert.equal(await verifyPassword('Gunslinger!2026', 'invalid-format'), false);
    assert.equal(await verifyPassword('Gunslinger!2026', 'bcrypt$abc$def'), false);
  });

  it('generates high-entropy session tokens and deterministic SHA-256 hashes', () => {
    const t1 = generateSessionToken();
    const t2 = generateSessionToken();
    assert.notEqual(t1, t2);
    assert.ok(t1.length >= 40);

    const h1 = hashSessionToken(t1);
    assert.equal(h1.length, 64);
    assert.equal(h1, hashSessionToken(t1));
    assert.notEqual(h1, hashSessionToken(t2));
  });

  it('normalizes client IP addresses safely', () => {
    assert.equal(normalizeClientIp('192.168.1.10'), '192.168.1.10');
    assert.equal(normalizeClientIp('::ffff:10.0.0.5'), '10.0.0.5');
    assert.equal(normalizeClientIp('203.0.113.5, 10.0.0.1'), '203.0.113.5');
    assert.equal(normalizeClientIp('not-an-ip'), null);
    assert.equal(normalizeClientIp(undefined), null);
  });

  it('enforces login brute-force rate limit and resets on success', () => {
    const ip = '198.51.100.77';
    const email = 'unit.ratelimit@gunslinger.local';
    resetLoginRateLimit(ip, email);

    for (let i = 0; i < 5; i += 1) {
      assert.equal(checkLoginRateLimit(ip, email).allowed, true);
      recordLoginFailure(ip, email);
    }

    const blocked = checkLoginRateLimit(ip, email);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds > 0);

    resetLoginRateLimit(ip, email);
    assert.equal(checkLoginRateLimit(ip, email).allowed, true);
  });
});
