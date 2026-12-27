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
import { AnalysisQueue } from "./queue.js";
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
  let closeDatabase: (() => void) | undefined;
  let testDirectory: string | undefined;

  afterEach(async () => {
    closeDatabase?.();
    if (testDirectory) rmSync(testDirectory, { recursive: true, force: true });
    app = undefined;
    closeDatabase = undefined;
    testDirectory = undefined;
  });

  async function startApi(analyzer: FakeAnalyzer, seed?: (repository: FeedbackRepository) => void) {
    testDirectory = mkdtempSync(join(tmpdir(), "feedback-api-test-"));
    const database = createDatabase(join(testDirectory, "feedback.sqlite"));
    closeDatabase = () => database.close();
    const repository = new FeedbackRepository(database);
    const queue = new AnalysisQueue(repository, analyzer);
    seed?.(repository);
    queue.recoverPending();
    app = createApp(repository, queue);
    return app;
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

  it("resumes queued and interrupted feedback on startup", async () => {
    const analyzer = new FakeAnalyzer();
    await startApi(analyzer, (repository) => {
      repository.create("Waiting feedback");
      const interrupted = repository.create("Interrupted feedback");
      repository.updateStatus(interrupted.id, "ANALYZING");

      const failed = repository.create("Failed feedback");
      repository.updateStatus(failed.id, "ANALYZING");
      repository.saveFailure(failed.id, "previous failure");
    });

    await vi.waitFor(async () => {
      const response = await request(app!).get("/feedback");
      expect(response.body).toEqual(expect.arrayContaining([
        expect.objectContaining({ content: "Waiting feedback", status: "DONE", attempt_count: 1 }),
        expect.objectContaining({ content: "Interrupted feedback", status: "DONE", attempt_count: 1 }),
        expect.objectContaining({ content: "Failed feedback", status: "FAILED", attempt_count: 1 })
      ]));
    });
    expect(analyzer.calls).toBe(2);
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
