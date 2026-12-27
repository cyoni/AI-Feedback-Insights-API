# Feedback Insights API

Feedback Insights is a backend service for collecting and analyzing product feedback. It uses OpenAI to summarize sentiment, extract feature requests, and suggest next steps.

## Architecture

The HTTP API and the Kafka consumer run as separate processes on the same host and share the SQLite file configured by `DATABASE_PATH`. Run one worker against this database and Kafka topic.

```mermaid
flowchart LR
    Client["Client"] -->|"Submit or list feedback"| API["HTTP API"]
    API -->|"Save feedback or read results"| DB[("SQLite · shared local file")]
    API -->|"Publish feedback ID after saving"| Kafka["Kafka · feedback.received"]
    Kafka -->|"Deliver analysis job"| Worker["Consumer worker"]
    Worker -->|"Load feedback and save result"| DB
    Worker -->|"Analyze feedback"| OpenAI["OpenAI"]
```

The API returns `201 Created` after Kafka acknowledges a submission. The worker saves the analysis or failure before KafkaJS marks the message processed. If Kafka redelivers a completed job, the worker skips it.

If publishing fails after the SQLite write, the API returns `503` with the saved feedback ID. Once Kafka is available, call `POST /feedback/:id/republish` with that ID. The same endpoint can recover a saved `RECEIVED` item if the API stopped before it could publish.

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

Start a local Kafka broker and create the topic. For example, with Docker:

```bash
docker run -d --name feedback-kafka -p 127.0.0.1:9092:9092 apache/kafka:3.9.1
# Once Kafka is ready:
docker exec feedback-kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --create --if-not-exists --topic feedback.received --partitions 1 --replication-factor 1
```

```bash
npm ci
cp .env.example .env
# Set OPENAI_API_KEY in .env
npm run dev
# In a second terminal, from the same directory:
npm run dev:worker
```

The API runs at `http://127.0.0.1:3000` by default. Run `npm test` for tests and `npm run build` to compile.

| Endpoint | What it does |
| --- | --- |
| `POST /feedback` | Accepts a JSON body with a non-empty `content` string. |
| `GET /feedback` | Lists submissions, statuses, and available results. |
| `POST /feedback/:id/retry` | Requeues an item in `FAILED` status. |
| `POST /feedback/:id/republish` | Publishes a job for a saved item in `RECEIVED` status. |
