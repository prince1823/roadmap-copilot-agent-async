import { Router, type Request, type Response } from "express";
import { RunRequestSchema } from "../agent/types.js";
import { getQueue } from "../queue/index.js";

const router = Router();

/**
 * POST /ai/roadmap-copilot/run/async
 *
 * Enqueue an async roadmap copilot job.
 * Supports idempotency via X-Idempotency-Key header or idempotency_key body field.
 */
router.post("/run/async", async (req: Request, res: Response) => {
  // ── 1. Validate request body ──
  const parsed = RunRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      success: false,
      error: "Invalid request body",
      details: parsed.error.errors.map((e) => ({
        path: e.path.join("."),
        message: e.message,
      })),
    });
    return;
  }

  // ── 2. Extract idempotency key ──
  const idempotencyKey =
    (req.headers["x-idempotency-key"] as string) ||
    (req.body.idempotency_key as string) ||
    undefined;

  // ── 3. Check for existing job with same idempotency key ──
  const queue = getQueue();
  if (idempotencyKey) {
    const existing = await queue.findByIdempotencyKey(idempotencyKey);
    if (existing) {
      res.status(200).json({
        jobId: existing.jobId,
        status: existing.status,
        message: "Duplicate submission — returning existing job",
        createdAt: existing.createdAt,
      });
      return;
    }
  }

  // ── 4. Enqueue job ──
  try {
    const jobId = await queue.enqueue(parsed.data, idempotencyKey);

    res.status(202).json({
      jobId,
      status: "queued",
      message: "Job enqueued successfully",
      poll_url: `/ai/roadmap-copilot/jobs/${jobId}`,
    });
  } catch (err) {
    console.error("Failed to enqueue job:", err);
    res.status(500).json({
      success: false,
      error: "Failed to enqueue job",
      details: err instanceof Error ? err.message : "Unknown error",
    });
  }
});

/**
 * GET /ai/roadmap-copilot/jobs/:jobId
 *
 * Get job status and result.
 */
router.get("/jobs/:jobId", async (req: Request, res: Response) => {
  const { jobId } = req.params;
  const queue = getQueue();

  const job = await queue.getJob(jobId);
  if (!job) {
    res.status(404).json({
      success: false,
      error: `Job not found: ${jobId}`,
    });
    return;
  }

  // Build response based on status
  const response: Record<string, unknown> = {
    jobId: job.jobId,
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    attempts: job.attempts,
  };

  if (job.status === "completed" && job.result) {
    // Return full agent response when complete
    response.result = job.result;
  }

  if (job.status === "failed" || job.status === "dead-letter") {
    response.error = job.error;
    response.failureReason = job.failureReason;
  }

  res.status(200).json(response);
});

export default router;
