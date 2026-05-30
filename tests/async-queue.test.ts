import { describe, it, expect, beforeEach } from "vitest";
import { MemoryQueue } from "../src/queue/memory-queue.js";

// Mock the LLM config so tests don't need a real API key
import { vi } from "vitest";
const mockCreate = vi.fn(async () => ({
  choices: [
    {
      message: {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "tc_finish",
            type: "function",
            function: {
              name: "finish",
              arguments: JSON.stringify({
                message:
                  "Updated month 4 with MLOps and saved roadmap priya-ds-2026.",
              }),
            },
          },
        ],
      },
    },
  ],
  usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
}));

const mockClient = {
  chat: { completions: { create: mockCreate } },
};

vi.mock("../src/llm/client.js", () => ({
  loadLLMConfig: () => ({
    provider: "test",
    apiKey: "test-key",
    model: "test-model",
  }),
  createLLMClient: () => mockClient,
  callLLM: async (_client: unknown, options: unknown) => {
    const result = await mockCreate();
    return {
      message: result.choices[0].message,
      usage: result.usage,
    };
  },
}));

const TEST_INPUT = {
  user_message: "Add MLOps to month 4 and save it.",
  session_history: [],
  token_budget_per_model_call: 3500,
  max_steps: 8,
};

describe("In-memory queue", () => {
  let queue: MemoryQueue;

  beforeEach(() => {
    queue = new MemoryQueue();
  });

  it("should enqueue a job and return a jobId", async () => {
    const jobId = await queue.enqueue(TEST_INPUT);
    expect(jobId).toMatch(/^job_/);
  });

  it("should retrieve a queued/active job by jobId", async () => {
    const jobId = await queue.enqueue(TEST_INPUT);
    const job = await queue.getJob(jobId);

    expect(job).not.toBeNull();
    expect(job!.jobId).toBe(jobId);
    expect(["queued", "active", "completed"]).toContain(job!.status);
    expect(job!.input).toEqual(TEST_INPUT);
  });

  it("should complete the job after processing", async () => {
    const jobId = await queue.enqueue(TEST_INPUT);

    // Wait for async processing
    await new Promise((r) => setTimeout(r, 500));

    const job = await queue.getJob(jobId);
    expect(job).not.toBeNull();
    expect(job!.status).toBe("completed");
    expect(job!.result).not.toBeNull();
    expect(job!.result!.success).toBe(true);
    expect(job!.attempts).toBe(1);
  });

  it("should support idempotency — duplicate key returns same job", async () => {
    const key = "test-idempotency-123";

    const jobId1 = await queue.enqueue(TEST_INPUT, key);
    const jobId2 = await queue.enqueue(TEST_INPUT, key);

    expect(jobId1).toBe(jobId2);
  });

  it("should return null for unknown jobId", async () => {
    const job = await queue.getJob("job_nonexistent");
    expect(job).toBeNull();
  });

  it("should return null for unknown idempotency key", async () => {
    const job = await queue.findByIdempotencyKey("unknown-key");
    expect(job).toBeNull();
  });

  it("should track job metadata correctly", async () => {
    const jobId = await queue.enqueue(TEST_INPUT, "meta-test");

    await new Promise((r) => setTimeout(r, 500));

    const job = await queue.getJob(jobId);
    expect(job).not.toBeNull();
    expect(job!.createdAt).toBeDefined();
    expect(job!.updatedAt).toBeDefined();
    expect(job!.maxAttempts).toBe(3);
    expect(job!.idempotencyKey).toBe("meta-test");
  });
});
