import { Logger, OnApplicationShutdown } from "@nestjs/common";
import { ThrottlerStorage, ThrottlerStorageService } from "@nestjs/throttler";
import { RedisConnection } from "bullmq";
import { randomUUID } from "node:crypto";
import { JwtService } from "@nestjs/jwt";

export async function workspaceRateTracker(
  request: {
    originalUrl?: string;
    ip?: string;
    headers: { authorization?: string };
  },
  jwt: JwtService,
  secret: string,
) {
  if (
    /^\/api\/workspaces(?:\/|\?|$)/.test(request.originalUrl ?? "") &&
    request.headers.authorization?.startsWith("Bearer ")
  ) {
    try {
      const claims = await jwt.verifyAsync<{ sub: unknown; sid: unknown }>(
        request.headers.authorization.slice(7),
        {
          secret,
          algorithms: ["HS256"],
          issuer: "taskflow-api",
          audience: "taskflow-web",
        },
      );
      if (
        typeof claims.sub === "string" &&
        /^[0-9a-f-]{36}$/i.test(claims.sub) &&
        typeof claims.sid === "string" &&
        /^[0-9a-f-]{36}$/i.test(claims.sid)
      )
        return `user:${claims.sub}`;
    } catch {
      // Invalid credentials retain the IP budget; AccessGuard still rejects them.
    }
  }
  return `ip:${request.ip ?? "unknown"}`;
}

const slidingWindow = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local ttl, limit, duration = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
local blocked = redis.call('PTTL', KEYS[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - ttl)
local count = redis.call('ZCARD', KEYS[1])
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
local expires = oldest[2] and math.max(1, tonumber(oldest[2]) + ttl - now) or ttl
if blocked > 0 then return {count, expires, 1, blocked} end
if count >= limit then
  if duration > 0 then redis.call('SET', KEYS[2], '1', 'PX', duration) end
  return {count, expires, 1, duration > 0 and duration or expires}
end
redis.call('ZADD', KEYS[1], now, ARGV[4])
redis.call('PEXPIRE', KEYS[1], ttl + duration)
return {count + 1, expires, 0, 0}
`;

export class RedisRateLimitStorage
  implements ThrottlerStorage, OnApplicationShutdown
{
  private readonly connection: RedisConnection;
  private readonly local = new ThrottlerStorageService();
  private readonly logger = new Logger(RedisRateLimitStorage.name);
  private degraded = false;
  constructor(
    url: string,
    private readonly namespace: string,
  ) {
    this.connection = new RedisConnection(
      {
        url,
        connectTimeout: 500,
        commandTimeout: 500,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        retryStrategy: (attempt) => Math.min(250 * attempt, 2000),
      },
      { blocking: false },
    );
    this.connection.on("error", () => this.fallbackWarning());
    void this.connection.client.catch(() => this.fallbackWarning());
  }
  get distributedReady() {
    return this.connection.status === "ready";
  }
  private fallbackWarning() {
    if (!this.degraded) {
      this.logger.warn("Rate limiter using bounded local fallback");
      this.degraded = true;
    }
  }
  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    name: string,
  ) {
    const local = await this.local.increment(
      key,
      ttl,
      limit,
      blockDuration,
      name,
    );
    if (local.isBlocked) return local;
    if (!this.distributedReady) {
      this.fallbackWarning();
      return local;
    }
    try {
      const client = await this.connection.client;
      const prefix = `taskflow:rate:${this.namespace}:{${key}}`;
      const result: unknown = await client.eval(
        slidingWindow,
        2,
        prefix,
        `${prefix}:blocked`,
        ttl,
        limit,
        blockDuration,
        randomUUID(),
      );
      if (
        !Array.isArray(result) ||
        result.length !== 4 ||
        !result.every(
          (value) => typeof value === "number" && Number.isFinite(value),
        )
      )
        throw new Error("Invalid limiter response");
      this.degraded = false;
      return {
        totalHits: Number(result[0]),
        timeToExpire: Math.ceil(Number(result[1]) / 1000),
        isBlocked: result[2] === 1,
        timeToBlockExpire: Math.ceil(Number(result[3]) / 1000),
      };
    } catch {
      this.fallbackWarning();
      return local;
    }
  }
  async onApplicationShutdown() {
    this.local.onApplicationShutdown();
    await this.connection.close(true);
  }
}
