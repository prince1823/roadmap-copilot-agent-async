import { v4 as uuidv4 } from "uuid";
import type { RunRequest } from "../agent/types.js";
import type { AgentResponse } from "../agent/types.js";
import type { JobMetadata, JobQueue } from "./types.js";
import { runAgentLoop } from "../agent/loop.js";
import { createLLMClient, loadLLMConfig } from "../llm/client.js";

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 2000;

/**
 * In-memory job queue — fallback when Redis is not available.
 *
 * Jobs are stored in a Map and processed inline via setTimeout.
 * Supports: retry policy, dead-letter capture, idempotency keys.
 * Does NOT survive process restart (by design — use Redis for durability).
 */
export class MemoryQueue implements JobQueue {
  private jobs = new Map<string, JobMetadata>();
  private idempotencyIndex = new Map<string, string>(); // key → jobId
  private timers: NodeJS.Timeout[] = [];

  async enqueue(input: RunRequest, idempotencyKey?: string): Promise<string> {
    // ── Idempotency check ──
    if (idempotencyKey) {
      const existingId = this.idempotencyIndex.get(idempotencyKey);
      if (existingId) {
        const existing = this.jobs.get(existingId);
        if (existing) return existingId;
      }
    }

    const jobId = `job_${uuidv4().slice(0, 12)}`;
    const now = new Date().toISOString();

    const job: JobMetadata = {
      jobId,
      status: "queued",
      idempotencyKey: idempotencyKey || undefined,
      createdAt: now,
      updatedAt: now,
      attempts: 0,
      maxAttempts: MAX_ATTEMPTS,
      input,
      result: null,
      error: null,
      failureReason: null,
    };

    this.jobs.set(jobId, job);
    if (idempotencyKey) {
      this.idempotencyIndex.set(idempotencyKey, jobId);
    }

    // Process async
    this.processJob(jobId);

    return jobId;
  }

  async getJob(jobId: string): Promise<JobMetadata | null> {
    return this.jobs.get(jobId) ?? null;
  }

  async findByIdempotencyKey(key: string): Promise<JobMetadata | null> {
    const jobId = this.idempotencyIndex.get(key);
    if (!jobId) return null;
    return this.jobs.get(jobId) ?? null;
  }

  async shutdown(): Promise<void> {
    for (const timer of this.timers) {
      clearTimeout(timer);
    }
    this.timers = [];
  }

  private processJob(jobId: string): void {
    // Use setTimeout(0) to process async (non-blocking)
    const timer = setTimeout(async () => {
      await this.executeJob(jobId);
    }, 0);
    this.timers.push(timer);
  }

  private async executeJob(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) return;

    job.status = "active";
    job.attempts += 1;
    job.updatedAt = new Date().toISOString();

    try {
      const config = loadLLMConfig();
      const client = createLLMClient(config);

      const result: AgentResponse = await runAgentLoop({
        client,
        model: config.model,
        provider: config.provider,
        request: job.input,
        timeoutMs: 30000,
      });

      job.status = "completed";
      job.result = result;
      job.error = null;
      job.updatedAt = new Date().toISOString();

      console.log(`[memory-queue] Job ${jobId} completed (attempt ${job.attempts})`);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : "Unknown error";
      job.error = errorMsg;
      job.updatedAt = new Date().toISOString();

      if (job.attempts < job.maxAttempts) {
        // ── Retry with backoff ──
        job.status = "queued";
        job.failureReason = `Transient failure (attempt ${job.attempts}): ${errorMsg}`;
        console.warn(
          `[memory-queue] Job ${jobId} failed (attempt ${job.attempts}/${job.maxAttempts}), retrying in ${RETRY_DELAY_MS}ms`
        );

        const timer = setTimeout(() => this.executeJob(jobId), RETRY_DELAY_MS);
        this.timers.push(timer);
      } else {
        // ── Dead-letter: permanent failure ──
        job.status = "dead-letter";
        job.failureReason = `Permanent failure after ${job.maxAttempts} attempts: ${errorMsg}`;
        console.error(
          `[memory-queue] Job ${jobId} moved to dead-letter after ${job.maxAttempts} attempts`
        );
      }
    }
  }
}
