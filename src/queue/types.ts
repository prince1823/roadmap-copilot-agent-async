import { z } from "zod";
import { RunRequestSchema, AgentResponseSchema } from "../agent/types.js";

// ── Job status ──

export type JobStatus = "queued" | "active" | "completed" | "failed" | "dead-letter";

// ── Job metadata ──

export const JobMetadataSchema = z.object({
  jobId: z.string(),
  status: z.enum(["queued", "active", "completed", "failed", "dead-letter"]),
  idempotencyKey: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  attempts: z.number().int(),
  maxAttempts: z.number().int(),
  input: RunRequestSchema,
  result: AgentResponseSchema.nullable(),
  error: z.string().nullable(),
  failureReason: z.string().nullable(),
});

export type JobMetadata = z.infer<typeof JobMetadataSchema>;

// ── Job status response ──

export const JobStatusResponseSchema = z.object({
  jobId: z.string(),
  status: z.enum(["queued", "active", "completed", "failed", "dead-letter"]),
  createdAt: z.string(),
  updatedAt: z.string(),
  attempts: z.number().int(),
  result: AgentResponseSchema.nullable().optional(),
  error: z.string().nullable().optional(),
});

export type JobStatusResponse = z.infer<typeof JobStatusResponseSchema>;

// ── Queue interface ──

export interface JobQueue {
  enqueue(input: z.infer<typeof RunRequestSchema>, idempotencyKey?: string): Promise<string>;
  getJob(jobId: string): Promise<JobMetadata | null>;
  findByIdempotencyKey(key: string): Promise<JobMetadata | null>;
  shutdown(): Promise<void>;
}
