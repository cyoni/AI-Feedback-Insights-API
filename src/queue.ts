import { FeedbackRepository } from "./db.js";
import { LlmAnalyzer } from "./types.js";

export class AnalysisQueue {
  private pending = Promise.resolve();

  constructor(
    private readonly repository: FeedbackRepository,
    private readonly analyzer: LlmAnalyzer
  ) {}

  enqueue(id: number): void {
    this.pending = this.pending.then(() => this.process(id)).catch(() => undefined);
  }

  private async process(id: number): Promise<void> {
    this.repository.updateStatus(id, "ANALYZING");
    const feedback = this.repository.getById(id);
    if (!feedback) return;

    try {
      const analysis = await this.analyzer.analyze(feedback.content);
      this.repository.saveAnalysis(id, analysis.rawResponse, analysis.result, analysis.metadata);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown analysis failure";
      const rawResponse = error instanceof AnalysisValidationError ? error.rawResponse : null;
      this.repository.saveFailure(id, message, rawResponse);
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
