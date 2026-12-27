# Feedback Insights API

A TypeScript API that turns product feedback into sentiment, feature requests, and an actionable insight. It stores submissions in SQLite and analyzes them in the background using OpenAI.

## Demo

**Submit feedback.** The API saves the submission and returns `201 Created` while analysis is queued.

![POST /feedback returns feedback ID 1 with status RECEIVED](docs/demo/submit.png)

With the API running, submit the sample feedback and list the results:

```bash
curl -fsS http://127.0.0.1:3000/feedback \
  -H 'Content-Type: application/json' \
  -d '{"content":"The export is useful, but please add CSV support."}'

curl -fsS http://127.0.0.1:3000/feedback
```

Repeat the GET request until the item reaches `DONE`.

## Run locally

    npm ci
    cp .env.example .env
    # Set OPENAI_API_KEY in .env, then start the server
    npm run dev

The API runs at `http://127.0.0.1:3000` by default. Run `npm test` for tests and `npm run build` to compile.

| Endpoint | What it does |
| --- | --- |
| `POST /feedback` | Accepts a JSON body with a non-empty `content` string. |
| `GET /feedback` | Lists submissions, statuses, and available results. |
| `POST /feedback/:id/retry` | Requeues an item in `FAILED` status. |

Run one server per SQLite database. On startup, it requeues pending and interrupted analyses. An interrupted provider request may run again.
