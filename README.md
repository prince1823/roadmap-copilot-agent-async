# Roadmap Copilot Agent API — with Async Jobs

A structured AI agent endpoint with synchronous and asynchronous execution modes, Redis/BullMQ job queue, and in-memory fallback.

> **Bonus assignment is implemented.** This repo extends the core assignment with async job processing.

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# Edit .env and set your LLM_API_KEY

# 3. Start the server (auto-detects Redis; falls back to in-memory queue)
npm start

# 4. (Optional) If using Redis, start the worker in a separate terminal
npm run worker
```

The server runs at `http://localhost:3000`.

## API Endpoints

### Sync (Core)

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/ai/roadmap-copilot/run` | Run copilot synchronously |
| `GET` | `/health` | Health check |

### Async (Bonus)

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/ai/roadmap-copilot/run/async` | Enqueue an async copilot job |
| `GET` | `/ai/roadmap-copilot/jobs/:jobId` | Get job status and result |

### Async Usage

```bash
# 1. Enqueue a job
curl -X POST http://localhost:3000/ai/roadmap-copilot/run/async \
  -H "Content-Type: application/json" \
  -H "X-Idempotency-Key: my-unique-key-123" \
  -d @examples/request.json

# Response: { "jobId": "job_abc123", "status": "queued", "poll_url": "/ai/roadmap-copilot/jobs/job_abc123" }

# 2. Poll for result
curl http://localhost:3000/ai/roadmap-copilot/jobs/job_abc123

# Response when completed: { "jobId": "...", "status": "completed", "result": { ...same schema as sync... } }
```

### Idempotency

Submit the same request twice with the same idempotency key — the second call returns the existing job instead of creating a duplicate:

```bash
# Both return the same jobId
curl -X POST .../run/async -H "X-Idempotency-Key: req-001" -d @examples/request.json
curl -X POST .../run/async -H "X-Idempotency-Key: req-001" -d @examples/request.json
```

The idempotency key can be passed as:
- `X-Idempotency-Key` header (recommended)
- `idempotency_key` field in the request body

## Queue Architecture

### Mode Selection

Set `QUEUE_MODE` in `.env`:

| Mode | Behavior |
|------|----------|
| `auto` (default) | Try Redis, fall back to in-memory if unavailable |
| `redis` | Require Redis (fails if not available) |
| `memory` | Always use in-memory (no Redis needed) |

### Architecture Diagram

```mermaid
flowchart LR
    Client([Client]) -->|POST /run/async| API[Express API]
    API -->|enqueue| Queue{Queue}
    Queue -->|Redis mode| Redis[(Redis + BullMQ)]
    Queue -->|Memory mode| Mem[(In-Memory Store)]
    Redis --> Worker[Worker Process]
    Mem --> InlineWorker[Inline Processing]
    Worker -->|run agent| Agent[Agent Loop]
    InlineWorker -->|run agent| Agent
    Agent -->|tool calls| LLM[LLM API]
    Agent -->|result| Store[(Job Store)]
    Client -->|GET /jobs/:id| API
    API -->|lookup| Store
    Store -->|status + result| API
```

### Request Flow

```
1. Client sends POST /ai/roadmap-copilot/run/async
2. Server validates input, checks idempotency key
3. Job enqueued → returns 202 with jobId
4. Worker picks up job:
   a. Runs the ReAct agent loop (same as sync)
   b. On success → stores result, status = "completed"
   c. On transient failure → retries (up to 3 attempts, exponential backoff)
   d. On permanent failure → moves to dead-letter, status = "dead-letter"
5. Client polls GET /ai/roadmap-copilot/jobs/:jobId
6. Returns status + full result when completed
```

## Failure Handling

| Failure Type | Handling |
|---|---|
| **Transient LLM error** | Retry up to 3 times with exponential backoff (2s, 4s, 8s) |
| **Permanent failure** | Job moved to dead-letter state after max attempts |
| **Redis unavailable** | Falls back to in-memory queue (in `auto` mode) |
| **Invalid job input** | Rejected at enqueue time with 400 error |
| **Worker crash** | BullMQ automatically re-queues active jobs on worker restart |
| **Duplicate submission** | Idempotency key returns existing job (no re-processing) |

### Job Status Lifecycle

```
queued → active → completed
                → failed → (retry) → active → ...
                → dead-letter (after max attempts)
```

## Redis Setup

### Option 1: Docker (recommended)

```bash
docker run -d --name redis -p 6379:6379 redis:7-alpine
```

### Option 2: Homebrew (macOS)

```bash
brew install redis
brew services start redis
```

### Option 3: No Redis

Set `QUEUE_MODE=memory` in `.env`. Jobs are processed inline in the API process. No worker needed.

## Running the Worker

When using Redis mode, start the worker in a separate terminal:

```bash
# Terminal 1: API server
npm start

# Terminal 2: Worker process
npm run worker
```

The worker connects to Redis, picks up jobs from the queue, and processes them using the same agent loop as the sync endpoint.

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `LLM_PROVIDER` | LLM provider name | `openrouter` |
| `LLM_API_KEY` | API key for the provider | *required* |
| `LLM_MODEL` | Model identifier | `openai/gpt-4o-mini` |
| `PORT` | Server port | `3000` |
| `REDIS_URL` | Redis connection URL | `redis://localhost:6379` |
| `QUEUE_MODE` | Queue backend: `auto`, `redis`, `memory` | `auto` |

## Scripts

| Command | Description |
|---------|-------------|
| `npm start` | Start API server (includes queue) |
| `npm run worker` | Start BullMQ worker (Redis mode only) |
| `npm run dev` | Start with hot-reload |
| `npm test` | Run all tests (40 tests) |
| `npm run check` | Validate response.json against schema + eval rules |
| `npm run generate-response` | Generate response.json from live LLM |

## Testing

```bash
npm test
```

40 tests across 5 files:
- **response-validation** — response.json passes schema
- **context-budget** — priority eviction, noise detection, compaction
- **guardrail** — confirm-before-write, argument validation
- **agent-errors** — retry + fallback, timeout, malformed args
- **async-queue** — enqueue, completion, idempotency, metadata

## Architecture

See [DESIGN.md](./DESIGN.md) for core agent design details.

## Bonus: Web UI

Open `http://localhost:3000` in your browser for a visual chat interface.
