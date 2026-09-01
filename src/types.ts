import { z } from "zod";

export const feedbackStatusSchema = z.enum(["RECEIVED", "ANALYZING", "DONE", "FAILED"]);
export type FeedbackStatus = z.infer<typeof feedbackStatusSchema>;

export const analysisResultSchema = z.object({
  sentiment: z.enum(["positive", "neutral", "negative"]),
  feature_requests: z.array(z.object({
    title: z.string(),
    confidence: z.number().min(0).max(1)
  }).strict()),
  actionable_insight: z.string()
}).strict();
export type AnalysisResult = z.infer<typeof analysisResultSchema>;

export interface Feedback {
  id: number;
  content: string;
  status: FeedbackStatus;
  created_at: string;
  updated_at: string;
  raw_ai_response: string | null;
  analysis_result: AnalysisResult | null;
  analysis_error: string | null;
  attempt_count: number;
  was_truncated: boolean;
  original_token_count: number | null;
  analysis_token_count: number | null;
}

export interface AnalysisMetadata {
  wasTruncated: boolean;
  originalTokenCount: number;
  analysisTokenCount: number;
}

export interface LlmAnalyzer {
  analyze(content: string): Promise<{
    rawResponse: string;
    result: AnalysisResult;
    metadata: AnalysisMetadata;
  }>;
}
