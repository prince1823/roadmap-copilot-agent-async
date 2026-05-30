import { MemoryQueue } from "./memory-queue.js";
import { RedisQueue } from "./redis-queue.js";
import type { JobQueue } from "./types.js";
import IORedis from "ioredis";

let queueInstance: JobQueue | null = null;

/**
 * Initialize the job queue.
 *
 * QUEUE_MODE controls behavior:
 * - "redis"  → BullMQ + Redis (fails if Redis unavailable)
 * - "memory" → In-memory fallback (no Redis needed)
 * - "auto"   → Try Redis, fall back to memory (default)
 */
export async function initQueue(): Promise<JobQueue> {
  if (queueInstance) return queueInstance;

  const mode = process.env.QUEUE_MODE || "auto";
  const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";

  if (mode === "memory") {
    console.log("[queue] Using in-memory queue (QUEUE_MODE=memory)");
    queueInstance = new MemoryQueue();
    return queueInstance;
  }

  if (mode === "redis") {
    console.log(`[queue] Using Redis queue at ${redisUrl}`);
    queueInstance = new RedisQueue(redisUrl);
    return queueInstance;
  }

  // auto mode: try Redis, fall back to memory
  try {
    const url = new URL(redisUrl);
    const redis = new IORedis({
      host: url.hostname,
      port: parseInt(url.port || "6379"),
      maxRetriesPerRequest: 1,
      connectTimeout: 3000,
      lazyConnect: true,
    });

    await redis.connect();
    await redis.ping();
    await redis.quit();

    console.log(`[queue] Redis available at ${redisUrl} — using Redis queue`);
    queueInstance = new RedisQueue(redisUrl);
  } catch {
    console.warn(
      `[queue] Redis not available at ${redisUrl} — falling back to in-memory queue`
    );
    queueInstance = new MemoryQueue();
  }

  return queueInstance;
}

export function getQueue(): JobQueue {
  if (!queueInstance) {
    throw new Error("Queue not initialized. Call initQueue() first.");
  }
  return queueInstance;
}

export type { JobQueue } from "./types.js";
