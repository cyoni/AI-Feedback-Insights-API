# Feedback Insights API

A small backend service that persists user feedback and asynchronously analyzes it with the OpenAI Responses API.

## Design decisions and tradeoffs

These are conscious engineering tradeoffs for the three-hour timebox:

- SQLite provides simple, reliable persistence.
- An in-process queue satisfies asynchronous processing without extra infrastructure.
- Structured Outputs and Zod provide both schema guidance and runtime validation.
- Raw AI output and validated analysis are stored separately for auditing.
- Long feedback is tokenized and truncated to 75% from the beginning and 25% from the end; the original text is preserved.

The queue is not durable, so jobs can be lost on process restart. A production version could use a separate worker with Kafka, retry topics, and dead-letter handling.

## AI Collaboration Log

### Tools used

- Codex: planning, implementation, debugging, refactoring, and tests.
- OpenAI Responses API with `gpt-5-mini`: runtime feedback analysis.
- `js-tiktoken`: token counting and truncation.

### Representative prompts

These prompts were refined during development:

1. According to the PDF, create a small TypeScript backend for the feedback task. First show me the desired architecture before implementing anything. Use SQLite, process the AI analysis in the background, and track each feedback item from received to done or failed.

2. Check the code for bugs with timeouts, invalid AI responses, validation, retries, and status changes. Suggest only fixes that fit the three-hour assignment.

3. Add a token limit for long feedback. Keep the original text, analyze the beginning and end if it is too long, save the token information, and add tests for it.

### Future improvements

With more time, I would replace the in-process queue with a durable worker service using Kafka, retry and dead-letter topics, stronger observability, and recovery for interrupted jobs.

## API

### Submit feedback

```http
POST /feedback
Content-Type: application/json
```

Request body:

```json
{
  "content": "The export feature is useful, but we need CSV support."
}
```

The endpoint persists the feedback and returns immediately with status `RECEIVED`. LLM analysis runs asynchronously.

### List feedback

```http
GET /feedback
```

Each item includes its status, timestamps, analysis result when available, raw AI response, error details, retry count, and token-truncation metadata.

### Retry failed analysis

```http
POST /feedback/:id/retry
```

Only `FAILED` items can be retried. Retrying clears stale analysis data and submits the original feedback for a new analysis attempt.

## Processing lifecycle

```text
RECEIVED -> ANALYZING -> DONE
                     -> FAILED -> RECEIVED (manual retry)
```

Invalid status transitions are rejected. Analysis failures include API errors, timeouts, invalid JSON, and schema validation failures.

## Setup

```bash
npm install
cp .env.example .env
```

Configure `.env`:

```env
PORT=3000
DATABASE_PATH=./data/feedback.sqlite
OPENAI_API_KEY=your_api_key
OPENAI_MODEL=gpt-5-mini
MAX_ANALYSIS_TOKENS=8000
```

Start the server:

```bash
npm run dev
```

Run tests and compile the project:

```bash
npm test
npm run build
```
