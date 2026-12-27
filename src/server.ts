import "dotenv/config";
import OpenAI from "openai";
import { createApp } from "./app.js";
import { OpenAiLlmAnalyzer } from "./analyzer.js";
import { createDatabase, FeedbackRepository } from "./db.js";
import { AnalysisQueue } from "./queue.js";

const apiKey = process.env.OPENAI_API_KEY;
const model = process.env.OPENAI_MODEL;
if (!apiKey || !model) {
  throw new Error("OPENAI_API_KEY and OPENAI_MODEL must be configured");
}

const database = createDatabase(process.env.DATABASE_PATH ?? "./data/feedback.sqlite");
const repository = new FeedbackRepository(database);
const maxAnalysisTokens = Number(process.env.MAX_ANALYSIS_TOKENS ?? 8000);
if (!Number.isInteger(maxAnalysisTokens) || maxAnalysisTokens <= 0) {
  throw new Error("MAX_ANALYSIS_TOKENS must be a positive integer");
}
const analyzer = new OpenAiLlmAnalyzer(new OpenAI({ apiKey, timeout: 15_000 }), model, maxAnalysisTokens);
const queue = new AnalysisQueue(repository, analyzer);
const app = createApp(repository, queue);
const port = Number(process.env.PORT ?? 3000);

const host = "127.0.0.1";
const server = app.listen(port, host, () => {
  queue.recoverPending();
  console.log(`Feedback API listening on http://${host}:${port}`);
});

function shutdown() {
  server.close(() => {
    database.close();
    process.exit(0);
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
