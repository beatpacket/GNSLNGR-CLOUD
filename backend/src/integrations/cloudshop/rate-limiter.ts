import { appConfig } from '../../infrastructure/config/env.ts';
import { CloudShopConfigurationError } from './errors.ts';

export const CLOUDSHOP_MAX_RATE_LIMIT_PER_MINUTE = 45;
export const CLOUDSHOP_RATE_WINDOW_MS = 60_000;

export interface RateLimiterOptions {
  maxRequestsPerMinute?: number;
  windowMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Single-process sliding-window rate limiter enforcing the Stage 1 CloudShop budget (<= 45 req/min).
 * Serializes slot acquisition through a promise chain so concurrent callers cannot race past the cap.
 */
export class CloudShopRateLimiter {
  public readonly maxRequestsPerMinute: number;
  public readonly windowMs: number;

  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timestamps: number[] = [];
  private tail: Promise<void> = Promise.resolve();

  constructor(options: RateLimiterOptions = {}) {
    const requested = options.maxRequestsPerMinute ?? CLOUDSHOP_MAX_RATE_LIMIT_PER_MINUTE;
    if (
      !Number.isInteger(requested) ||
      requested < 1 ||
      requested > CLOUDSHOP_MAX_RATE_LIMIT_PER_MINUTE
    ) {
      throw new CloudShopConfigurationError(
        `CloudShop rateLimitPerMinute must be an integer between 1 and ${CLOUDSHOP_MAX_RATE_LIMIT_PER_MINUTE}`,
      );
    }

    const windowMs = options.windowMs ?? CLOUDSHOP_RATE_WINDOW_MS;
    if (!Number.isInteger(windowMs) || windowMs < 1) {
      throw new CloudShopConfigurationError('CloudShop rate limiter windowMs must be a positive integer');
    }

    this.maxRequestsPerMinute = requested;
    this.windowMs = windowMs;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
  }

  public acquire(): Promise<void> {
    const run = async (): Promise<void> => {
      while (true) {
        const current = this.now();
        while (this.timestamps.length > 0 && current - this.timestamps[0]! >= this.windowMs) {
          this.timestamps.shift();
        }

        if (this.timestamps.length < this.maxRequestsPerMinute) {
          this.timestamps.push(current);
          return;
        }

        const oldest = this.timestamps[0]!;
        const waitMs = Math.max(1, this.windowMs - (current - oldest));
        await this.sleep(waitMs);
      }
    };

    const next = this.tail.then(run, run);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

/**
 * Shared default limiter across all CloudShopReadOnlyClient instances so multiple backend modules
 * cannot bypass the 45 req/min global ceiling by instantiating separate clients.
 */
export const sharedCloudShopRateLimiter = new CloudShopRateLimiter({
  maxRequestsPerMinute: Math.min(
    CLOUDSHOP_MAX_RATE_LIMIT_PER_MINUTE,
    appConfig.cloudshop.rateLimitPerMinute,
  ),
});
