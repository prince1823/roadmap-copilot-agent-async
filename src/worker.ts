/**
 * BullMQ Worker — processes roadmap copilot jobs from Redis.
 *
 * Usage: npm run worker
 * Requires: Redis running at REDIS_URL
 */

import "dotenv/config";
import { Worker } from "bullmq";
import { runAgentLoop } from "./agent/loop.js";
import { createLLMClient, loadLLMConfig } from "./llm/client.js";
import { RunRequestSchema } from "./agent/types.js";
import { QUEUE_NAME, MAX_ATTEMPTS } from "./queue/redis-queue.js";

const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";
const url = new URL(redisUrl);

const worker = new Worker(
  QUEUE_NAME,
  async (job) => {
    const startTime = Date.now();
    console.log(
      `[worker] Processing job ${job.id} (attempt ${job.attemptsMade + 1}/${MAX_ATTEMPTS})`
    );

    // Validate input
    const parsed = RunRequestSchema.safeParse(job.data.input);
    if (!parsed.success) {
      throw new Error(`Invalid job input: ${parsed.error.message}`);
    }

    // Run agent
    const config = loadLLMConfig();
    const client = createLLMClient(config);

    const result = await runAgentLoop({
      client,
      model: config.model,
      provider: config.provider,
      request: parsed.data,
      timeoutMs: 30000,
    });

    const elapsed = Date.now() - startTime;
    console.log(
      `[worker] Job ${job.id} completed in ${elapsed}ms — success=${result.success}, roadmap_updated=${result.roadmap_updated}`
    );

    return result;
  },
  {
    connection: {
      host: url.hostname,
      port: parseInt(url.port || "6379"),
    },
    concurrency: 3,
  }
);

worker.on("failed", (job, err) => {
  if (!job) return;
  const isDeadLetter = job.attemptsMade >= MAX_ATTEMPTS;
  if (isDeadLetter) {
    console.error(
      `[worker] Job ${job.id} DEAD-LETTERED after ${job.attemptsMade} attempts: ${err.message}`
    );
  } else {
    console.warn(
      `[worker] Job ${job.id} failed (attempt ${job.attemptsMade}/${MAX_ATTEMPTS}): ${err.message}`
    );
  }
});

worker.on("error", (err) => {
  console.error("[worker] Worker error:", err.message);
});

console.log(`[worker] Roadmap Copilot worker started, connected to ${redisUrl}`);
console.log(`[worker] Listening for jobs on queue "${QUEUE_NAME}"...`);

// Graceful shutdown
process.on("SIGINT", async () => {
  console.log("[worker] Shutting down...");
  await worker.close();
  process.exit(0);
});

process.on("SIGTERM", async () => {
  console.log("[worker] Shutting down...");
  await worker.close();
  process.exit(0);
});
