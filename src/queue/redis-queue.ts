import { Queue, type JobsOptions } from "bullmq";
import { v4 as uuidv4 } from "uuid";
import type { RunRequest, AgentResponse } from "../agent/types.js";
import type { JobMetadata, JobQueue } from "./types.js";

const QUEUE_NAME = "roadmap-copilot";
const MAX_ATTEMPTS = 3;

/**
 * Redis-backed job queue using BullMQ.
 *
 * Jobs are persisted in Redis. A separate worker process (`npm run worker`)
 * picks them up and runs the agent loop. Supports retry with exponential
 * backoff and dead-letter capture.
 */
export class RedisQueue implements JobQueue {
  private queue: Queue;
  private redisUrl: string;

  constructor(redisUrl: string) {
    this.redisUrl = redisUrl;
    const url = new URL(redisUrl);
    this.queue = new Queue(QUEUE_NAME, {
      connection: {
        host: url.hostname,
        port: parseInt(url.port || "6379"),
      },
    });
  }

  async enqueue(input: RunRequest, idempotencyKey?: string): Promise<string> {
    // ── Idempotency: use the key as the BullMQ job ID ──
    const jobId = idempotencyKey || `job_${uuidv4().slice(0, 12)}`;

    const jobOpts: JobsOptions = {
      jobId,
      attempts: MAX_ATTEMPTS,
      backoff: {
        type: "exponential",
        delay: 2000,
      },
      removeOnComplete: false,
      removeOnFail: false,
    };

    // BullMQ deduplicates by jobId — if a job with this ID exists, it returns it
    await this.queue.add("run-copilot", { input }, jobOpts);

    return jobId;
  }

  async getJob(jobId: string): Promise<JobMetadata | null> {
    const job = await this.queue.getJob(jobId);
    if (!job) return null;

    const state = await job.getState();
    const result = job.returnvalue as AgentResponse | null;
    const failedReason = job.failedReason;

    let status: JobMetadata["status"];
    switch (state) {
      case "waiting":
      case "delayed":
        status = "queued";
        break;
      case "active":
        status = "active";
        break;
      case "completed":
        status = "completed";
        break;
      case "failed":
        status = job.attemptsMade >= MAX_ATTEMPTS ? "dead-letter" : "failed";
        break;
      default:
        status = "queued";
    }

    return {
      jobId: job.id || jobId,
      status,
      idempotencyKey: job.id || undefined,
      createdAt: new Date(job.timestamp).toISOString(),
      updatedAt: new Date(job.processedOn || job.timestamp).toISOString(),
      attempts: job.attemptsMade,
      maxAttempts: MAX_ATTEMPTS,
      input: job.data.input,
      result: result ?? null,
      error: failedReason ?? null,
      failureReason: failedReason ?? null,
    };
  }

  async findByIdempotencyKey(key: string): Promise<JobMetadata | null> {
    // BullMQ uses jobId as the idempotency key
    return this.getJob(key);
  }

  async shutdown(): Promise<void> {
    await this.queue.close();
  }
}

export { QUEUE_NAME, MAX_ATTEMPTS };
