# Feedback Insights API

Feedback Insights is a backend service for collecting and analyzing product feedback. It uses OpenAI to summarize sentiment, extract feature requests, and suggest next steps.

## Demo

**Submit feedback.** A finance team requests a tax column in its invoice export. The API returns `201 Created` and queues the submission for analysis.

![POST /feedback returns feedback ID 1 with status RECEIVED](docs/demo/submit.png)

**View the analysis.**

```http
GET /feedback
```

**200 OK.** The completed submission appears with status `DONE`. This response was captured from the local API using a fixed analysis result.

```json
[
  {
    "id": 1,
    "status": "DONE",
    "analysis_result": {
      "sentiment": "negative",
      "feature_requests": [
        {
          "title": "Include tax amounts in invoice CSV exports",
          "confidence": 0.99
        }
      ],
      "actionable_insight": "Add a tax amount column to invoice CSV exports to support monthly reconciliation."
    }
  }
]
```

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
