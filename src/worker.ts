import "dotenv/config";
import OpenAI from "openai";
import { OpenAiLlmAnalyzer } from "./analyzer.js";
import { createDatabase, FeedbackRepository } from "./db.js";
import { createKafka, feedbackTopic } from "./kafka.js";
import { AnalysisWorker } from "./queue.js";

const apiKey = process.env.OPENAI_API_KEY;
const model = process.env.OPENAI_MODEL;
if (!apiKey || !model) {
  throw new Error("OPENAI_API_KEY and OPENAI_MODEL must be configured");
}
const maxAnalysisTokens = Number(process.env.MAX_ANALYSIS_TOKENS ?? 8000);
if (!Number.isInteger(maxAnalysisTokens) || maxAnalysisTokens <= 0) {
  throw new Error("MAX_ANALYSIS_TOKENS must be a positive integer");
}

const database = createDatabase(process.env.DATABASE_PATH ?? "./data/feedback.sqlite");
const repository = new FeedbackRepository(database);
const analyzer = new OpenAiLlmAnalyzer(
  new OpenAI({ apiKey, timeout: 15_000, maxRetries: 0 }),
  model,
  maxAnalysisTokens
);
const worker = new AnalysisWorker(repository, analyzer);
const consumer = createKafka().consumer({
  groupId: process.env.KAFKA_GROUP_ID ?? "feedback-analysis",
  allowAutoTopicCreation: false,
  sessionTimeout: 60_000
});

async function shutdown() {
  try {
    await consumer.disconnect();
  } finally {
    database.close();
  }
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

try {
  await consumer.connect();
  await consumer.subscribe({ topic: feedbackTopic, fromBeginning: true });
  await consumer.run({
    async eachMessage({ message }) {
      const id = Number(message.value?.toString());
      if (!Number.isSafeInteger(id) || id <= 0) {
        console.warn("Ignoring invalid feedback ID from Kafka");
        return;
      }
      await worker.process(id);
    }
  });
} catch (error) {
  await shutdown();
  throw error;
}
