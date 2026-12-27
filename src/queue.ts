import { FeedbackRepository } from "./db.js";
import { LlmAnalyzer } from "./types.js";

export class AnalysisWorker {
  constructor(
    private readonly repository: FeedbackRepository,
    private readonly analyzer: LlmAnalyzer
  ) {}

  async process(id: number): Promise<void> {
    const feedback = this.repository.getById(id);
    if (!feedback || feedback.status === "DONE" || feedback.status === "FAILED") return;

    if (feedback.status === "RECEIVED") {
      this.repository.updateStatus(id, "ANALYZING");
    }

    const analysis = await this.analyzer.analyze(feedback.content).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "Unknown analysis failure";
      const rawResponse = error instanceof AnalysisValidationError ? error.rawResponse : null;
      this.repository.saveFailure(id, message, rawResponse);
      return null;
    });

    if (analysis) {
      this.repository.saveAnalysis(id, analysis.rawResponse, analysis.result, analysis.metadata);
    }
  }
}

export class AnalysisValidationError extends Error {
  constructor(
    message: string,
    readonly rawResponse: string
  ) {
    super(message);
    this.name = "AnalysisValidationError";
  }
}
