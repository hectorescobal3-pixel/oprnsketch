import Redis from 'ioredis';

export interface RateLimitConfig {
  windowSeconds: number;
  maxRequests: number;
}

export interface RateLimitResult {
  allowed: boolean;
  totalRequests: number;
  remaining: number;
  resetSeconds: number;
  retryAfterSeconds: number;
}

/**
 * Normaliza endereços IP para sub-rede (/24 para IPv4, /64 para IPv6)
 * mitigando ataques distribuídos / rotação de endereços dentro do mesmo bloco.
 * Identificadores não-IP (ex.: UID) são preservados intactos.
 */
export function normalizeIpToSubnet(rawIdentifier?: string | null): string {
  const clean = String(rawIdentifier || '').trim();
  if (!clean) return 'anon';

  const v4Mapped = clean.toLowerCase().startsWith('::ffff:') ? clean.slice(7) : clean;
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v4Mapped);
  if (ipv4Match) {
    return `${ipv4Match[1]}.${ipv4Match[2]}.${ipv4Match[3]}.0/24`;
  }

  if (clean.includes(':') && /^[0-9a-fA-F:]+$/.test(clean)) {
    const [left = '', right = ''] = clean.split('::');
    const leftParts = left ? left.split(':').filter(Boolean) : [];
    const rightParts = right ? right.split(':').filter(Boolean) : [];
    const missing = Math.max(0, 8 - leftParts.length - rightParts.length);
    const full = [...leftParts, ...Array(missing).fill('0'), ...rightParts]
      .slice(0, 8)
      .map((h) => h.toLowerCase().padStart(4, '0'));
    return `${full.slice(0, 4).join(':')}::/64`;
  }

  return clean;
}

export class DistributedRateLimiter {
  constructor(private readonly redis: Redis) {}

  /**
   * Redis Sliding Window rate limiter using Sorted Sets (ZSET) with progressive backoff.
   * Key pattern: rl:{prefix}:{identifier}
   * Never calls zadd on already-blocked requests.
   */
  public async consume(
    prefix: string,
    identifier: string,
    config: RateLimitConfig
  ): Promise<RateLimitResult> {
    const normalizedId = normalizeIpToSubnet(identifier);
    const key = `rl:${prefix}:${normalizedId}`;
    const strikeKey = `rl_strikes:${prefix}:${normalizedId}`;
    const now = Date.now();
    const windowStart = now - config.windowSeconds * 1000;

    // 1. Clean expired entries and count active requests without writing yet
    const checkPipeline = this.redis.pipeline();
    checkPipeline.zremrangebyscore(key, '-inf', windowStart);
    checkPipeline.zcard(key);
    const checkResults = await checkPipeline.exec();
    if (!checkResults) {
      throw new Error('REDIS_PIPELINE_ERROR: Failed to execute rate limit check pipeline.');
    }

    const currentCount = (checkResults[1]?.[1] as number) || 0;
    const allowed = currentCount < config.maxRequests;

    if (!allowed) {
      let strikes = 1;
      if (typeof this.redis.incr === 'function') {
        try {
          strikes = Number(await this.redis.incr(strikeKey)) || 1;
          if (typeof this.redis.expire === 'function') {
            await this.redis.expire(strikeKey, Math.max(config.windowSeconds * 2, 300));
          }
        } catch {
          strikes = 1;
        }
      }
      const retryAfterSeconds = Math.min(
        config.windowSeconds,
        Math.pow(2, Math.min(Math.max(strikes - 1, 0), 6))
      );
      return {
        allowed: false,
        totalRequests: currentCount,
        remaining: 0,
        resetSeconds: config.windowSeconds,
        retryAfterSeconds,
      };
    }

    // 2. Only record timestamp when allowed
    const writePipeline = this.redis.pipeline();
    writePipeline.zadd(key, now, `${now}-${Math.random()}`);
    writePipeline.expire(key, config.windowSeconds * 2);
    await writePipeline.exec();

    if (typeof this.redis.del === 'function') {
      await this.redis.del(strikeKey).catch(() => undefined);
    }

    const remaining = Math.max(0, config.maxRequests - currentCount - 1);
    return {
      allowed: true,
      totalRequests: currentCount + 1,
      remaining,
      resetSeconds: config.windowSeconds,
      retryAfterSeconds: 0,
    };
  }

  // Pre-configured rate limits as per specification
  public static readonly AUTH_LIMIT: RateLimitConfig = { windowSeconds: 60, maxRequests: 5 }; // 5 req/min
  public static readonly OCR_LIMIT: RateLimitConfig = { windowSeconds: 60, maxRequests: 15 };  // 15 req/min
  public static readonly API_LIMIT: RateLimitConfig = { windowSeconds: 60, maxRequests: 120 }; // 120 req/min
}
