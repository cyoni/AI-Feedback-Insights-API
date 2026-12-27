import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import OpenAI from "openai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getEncoding } from "js-tiktoken";
import { OpenAiLlmAnalyzer, truncateTokens } from "./analyzer.js";
import { assertTransition } from "./state-machine.js";
import { createApp } from "./app.js";
import { createDatabase, FeedbackRepository } from "./db.js";
import { AnalysisWorker } from "./queue.js";
import { AnalysisMetadata, AnalysisResult, LlmAnalyzer } from "./types.js";

const result: AnalysisResult = {
  sentiment: "neutral",
  feature_requests: [],
  actionable_insight: "Review the feedback."
};

class FakeAnalyzer implements LlmAnalyzer {
  shouldFail = false;
  calls = 0;

  async analyze(_content: string) {
    this.calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 25));
    if (this.shouldFail) throw new Error("simulated provider failure");

    const metadata: AnalysisMetadata = {
      wasTruncated: false,
      originalTokenCount: 3,
      analysisTokenCount: 3
    };
    return { rawResponse: JSON.stringify(result), result, metadata };
  }
}

describe("feedback API", () => {
  let app: ReturnType<typeof createApp> | undefined;
  let closeDatabase: (() => Promise<void>) | undefined;
  let testDirectory: string | undefined;

  afterEach(async () => {
    await closeDatabase?.();
    if (testDirectory) rmSync(testDirectory, { recursive: true, force: true });
    app = undefined;
    closeDatabase = undefined;
    testDirectory = undefined;
  });

  async function startApi(analyzer: FakeAnalyzer) {
    testDirectory = mkdtempSync(join(tmpdir(), "feedback-api-test-"));
    const databasePath = join(testDirectory, "feedback.sqlite");
    const database = createDatabase(databasePath);
    const workerDatabase = createDatabase(databasePath);
    let pending = Promise.resolve();
    closeDatabase = async () => {
      await pending;
      workerDatabase.close();
      database.close();
    };
    const repository = new FeedbackRepository(database);
    const worker = new AnalysisWorker(new FeedbackRepository(workerDatabase), analyzer);
    const publish = vi.fn(async (id: number) => {
      pending = pending.then(() => worker.process(id));
    });
    app = createApp(repository, { publish });
    return { publish, repository, worker };
  }

  async function waitForStatus<T extends object>(expected: string): Promise<T> {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = await request(app!).get("/feedback");
      const items = response.body as Array<{ status: string }>;
      if (items[0]?.status === expected) return items[0] as T;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    throw new Error(`Timed out waiting for status ${expected}`);
  }

  it("keeps saved feedback available to republish when Kafka is unavailable", async () => {
    const analyzer = new FakeAnalyzer();
    const { publish, repository } = await startApi(analyzer);
    publish.mockRejectedValueOnce(new Error("Kafka unavailable"));

    const submission = await request(app!).post("/feedback").send({ content: "Needs CSV export." });
    expect(submission.status).toBe(503);
    const id = submission.body.id;
    expect(repository.getById(id)).toMatchObject({ status: "RECEIVED", content: "Needs CSV export." });
    expect(analyzer.calls).toBe(0);

    const recovery = await request(app!).post(`/feedback/${id}/republish`);
    expect(recovery.status).toBe(202);
    expect(recovery.body.id).toBe(id);
    await waitForStatus("DONE");

    const duplicate = await request(app!).post(`/feedback/${id}/republish`);
    expect(duplicate.status).toBe(409);
    expect(repository.list()).toHaveLength(1);
  });

  it("waits for Kafka acknowledgement before returning a successful submission", async () => {
    const { publish } = await startApi(new FakeAnalyzer());
    let acknowledge!: () => void;
    publish.mockImplementationOnce(() => new Promise<void>((resolve) => {
      acknowledge = resolve;
    }));
    const complete = vi.fn();
    const response = request(app!).post("/feedback").send({ content: "Needs CSV export." }).then(complete);
    try {
      await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
      expect(complete).not.toHaveBeenCalled();
    } finally {
      acknowledge?.();
    }
    await response;
    expect(complete.mock.calls[0]?.[0].status).toBe(201);
  });

  it("skips completed messages delivered again by Kafka", async () => {
    const analyzer = new FakeAnalyzer();
    const { repository, worker } = await startApi(analyzer);
    const feedback = repository.create("Run once");
    await worker.process(feedback.id);
    await worker.process(feedback.id);

    expect(analyzer.calls).toBe(1);
    expect(repository.getById(feedback.id)).toMatchObject({ status: "DONE", attempt_count: 1 });
  });

  it("resumes an interrupted analysis when Kafka redelivers the message", async () => {
    const analyzer = new FakeAnalyzer();
    const { repository, worker } = await startApi(analyzer);
    const feedback = repository.create("Resume this feedback");
    repository.updateStatus(feedback.id, "ANALYZING");

    await worker.process(feedback.id);

    expect(repository.getById(feedback.id)).toMatchObject({ status: "DONE", attempt_count: 1 });
  });

  it("rejects empty feedback", async () => {
    await startApi(new FakeAnalyzer());
    const response = await request(app!).post("/feedback").send({ content: "   " });

    expect(response.status).toBe(400);
  });

  it("rejects malformed JSON", async () => {
    await startApi(new FakeAnalyzer());
    const response = await request(app!)
      .post("/feedback")
      .set("content-type", "application/json")
      .send("{invalid-json");

    expect(response.status).toBe(400);
  });

  it("returns before asynchronous analysis completes and persists DONE", async () => {
    const analyzer = new FakeAnalyzer();
    await startApi(analyzer);
    const response = await request(app!).post("/feedback").send({ content: "The export feature needs CSV support." });
    const submitted = response.body as { status: string };

    expect(response.status).toBe(201);
    expect(submitted.status).toBe("RECEIVED");

    const completed = await waitForStatus<{
      status: string;
      raw_ai_response: string;
      analysis_result: AnalysisResult;
      was_truncated: boolean;
      original_token_count: number;
      analysis_token_count: number;
    }>("DONE");
    expect(completed.raw_ai_response).toBe(JSON.stringify(result));
    expect(completed.analysis_result).toEqual(result);
    expect(completed.was_truncated).toBe(false);
    expect(completed.original_token_count).toBe(3);
    expect(completed.analysis_token_count).toBe(3);
    expect(analyzer.calls).toBe(1);
  });

  it("marks failures and allows them to be retried", async () => {
    const analyzer = new FakeAnalyzer();
    analyzer.shouldFail = true;
    await startApi(analyzer);
    const createResponse = await request(app!).post("/feedback").send({ content: "This request will fail once." });
    const created = createResponse.body as { id: number };
    const failed = await waitForStatus<{ id: number; analysis_error: string }>("FAILED");
    expect(failed.id).toBe(created.id);
    expect(failed.analysis_error).toBe("simulated provider failure");

    analyzer.shouldFail = false;
    const retryResponse = await request(app!).post(`/feedback/${created.id}/retry`);
    expect(retryResponse.status).toBe(202);
    const completed = await waitForStatus<{ attempt_count: number }>("DONE");
    expect(completed.attempt_count).toBe(2);
    expect(analyzer.calls).toBe(2);
  });

  it("allows a failed retry publish to be recovered through republish", async () => {
    const analyzer = new FakeAnalyzer();
    analyzer.shouldFail = true;
    const { publish, repository } = await startApi(analyzer);
    const submission = await request(app!).post("/feedback").send({ content: "Try again." });
    const id = submission.body.id;
    await waitForStatus("FAILED");

    analyzer.shouldFail = false;
    publish.mockRejectedValueOnce(new Error("Kafka unavailable"));
    const retry = await request(app!).post(`/feedback/${id}/retry`);
    expect(retry.status).toBe(503);
    expect(retry.body.id).toBe(id);
    expect(repository.getById(id)?.status).toBe("RECEIVED");

    const recovery = await request(app!).post(`/feedback/${id}/republish`);
    expect(recovery.status).toBe(202);
    await waitForStatus("DONE");
    expect(repository.getById(id)?.attempt_count).toBe(2);
  });

  it("clears stale analysis data when retrying", async () => {
    const analyzer = new FakeAnalyzer();
    analyzer.shouldFail = true;
    await startApi(analyzer);
    const createResponse = await request(app!).post("/feedback").send({ content: "Retry this feedback." });
    const created = createResponse.body as { id: number };
    await waitForStatus<{ id: number }>("FAILED");

    analyzer.shouldFail = false;
    const retryResponse = await request(app!).post(`/feedback/${created.id}/retry`);
    expect(retryResponse.body.raw_ai_response).toBeNull();
    expect(retryResponse.body.analysis_result).toBeNull();
    expect(retryResponse.body.status).toBe("RECEIVED");
    await waitForStatus("DONE");
  });
});

describe("OpenAI analyzer", () => {
  it("passes literal special-token text to the provider", async () => {
    const client = new OpenAI({ apiKey: "test-key" });
    const providerError = new Error("simulated provider error");
    const create = vi.spyOn(client.responses, "create").mockRejectedValue(providerError);
    const analyzer = new OpenAiLlmAnalyzer(client, "gpt-5-mini");
    const content = "The interface displayed <|endoftext|>.";

    await expect(analyzer.analyze(content)).rejects.toBe(providerError);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      input: expect.arrayContaining([{ role: "user", content }])
    }));
  });
});

describe("token-length guardrail", () => {
  const encoding = getEncoding("o200k_base");

  it("leaves inputs within the limit unchanged", () => {
    const tokens = encoding.encode("small feedback");
    expect(truncateTokens(tokens, 100, encoding)).toEqual(tokens);
  });

  it("preserves the beginning and end of oversized inputs", () => {
    const original = encoding.encode(
      "BEGINNING " + Array.from({ length: 100 }, (_, index) => `middle-${index}`).join(" ") + " ENDING"
    );
    const truncated = truncateTokens(original, 30, encoding);
    const decoded = encoding.decode(truncated);

    expect(truncated.length).toBe(30);
    expect(decoded).toContain("BEGINNING");
    expect(decoded).toContain("content truncated");
    expect(decoded).toContain("ENDING");
  });
});

describe("feedback state machine", () => {
  it("allows the expected lifecycle transitions", () => {
    expect(() => assertTransition("RECEIVED", "ANALYZING")).not.toThrow();
    expect(() => assertTransition("ANALYZING", "DONE")).not.toThrow();
    expect(() => assertTransition("ANALYZING", "FAILED")).not.toThrow();
    expect(() => assertTransition("FAILED", "RECEIVED")).not.toThrow();
  });

  it("rejects invalid transitions", () => {
    expect(() => assertTransition("DONE", "ANALYZING")).toThrow(/DONE -> ANALYZING/);
    expect(() => assertTransition("RECEIVED", "DONE")).toThrow(/RECEIVED -> DONE/);
    expect(() => assertTransition("FAILED", "DONE")).toThrow(/FAILED -> DONE/);
  });
});
