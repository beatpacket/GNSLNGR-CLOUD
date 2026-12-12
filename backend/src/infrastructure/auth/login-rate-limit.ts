const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_ATTEMPTS_PER_ACCOUNT = 5;
const MAX_ATTEMPTS_PER_IP = 20;
const MAX_TRACKED_KEYS = 5000;

interface RateLimitBucket {
  timestamps: number[];
}

const accountBuckets = new Map<string, RateLimitBucket>();
const ipBuckets = new Map<string, RateLimitBucket>();

function pruneBucket(timestamps: number[], now: number): number[] {
  const cutoff = now - WINDOW_MS;
  return timestamps.filter((ts) => ts > cutoff);
}

function evictIfOversized(map: Map<string, RateLimitBucket>, now: number): void {
  if (map.size <= MAX_TRACKED_KEYS) return;
  for (const [key, bucket] of map.entries()) {
    const active = pruneBucket(bucket.timestamps, now);
    if (active.length === 0) {
      map.delete(key);
    } else {
      bucket.timestamps = active;
    }
  }
}

function getBucketRetryAfterSeconds(
  map: Map<string, RateLimitBucket>,
  key: string,
  limit: number,
  now: number,
): number {
  const bucket = map.get(key);
  if (!bucket) return 0;

  const active = pruneBucket(bucket.timestamps, now);
  if (active.length === 0) {
    map.delete(key);
    return 0;
  }
  bucket.timestamps = active;

  if (active.length < limit) {
    return 0;
  }

  const oldest = active[0] ?? now;
  const remainingMs = Math.max(1000, oldest + WINDOW_MS - now);
  return Math.ceil(remainingMs / 1000);
}

function appendFailure(map: Map<string, RateLimitBucket>, key: string, now: number): void {
  evictIfOversized(map, now);
  const existing = map.get(key);
  const active = existing ? pruneBucket(existing.timestamps, now) : [];
  active.push(now);
  map.set(key, { timestamps: active });
}

function makeAccountKey(ip: string | null, email: string): string {
  return `${ip ?? 'unknown'}|${email.trim().toLowerCase()}`;
}

export function checkLoginRateLimit(
  ip: string | null,
  email: string,
): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const accountRetry = getBucketRetryAfterSeconds(
    accountBuckets,
    makeAccountKey(ip, email),
    MAX_ATTEMPTS_PER_ACCOUNT,
    now,
  );
  const ipRetry = ip
    ? getBucketRetryAfterSeconds(ipBuckets, ip, MAX_ATTEMPTS_PER_IP, now)
    : 0;

  const retryAfterSeconds = Math.max(accountRetry, ipRetry);
  return {
    allowed: retryAfterSeconds === 0,
    retryAfterSeconds,
  };
}

export function recordLoginFailure(ip: string | null, email: string): void {
  const now = Date.now();
  appendFailure(accountBuckets, makeAccountKey(ip, email), now);
  if (ip) {
    appendFailure(ipBuckets, ip, now);
  }
}

export function resetLoginRateLimit(ip: string | null, email: string): void {
  accountBuckets.delete(makeAccountKey(ip, email));
}
