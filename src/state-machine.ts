import { FeedbackStatus } from "./types.js";

const allowedTransitions: Record<FeedbackStatus, readonly FeedbackStatus[]> = {
  RECEIVED: ["ANALYZING"],
  ANALYZING: ["DONE", "FAILED"],
  DONE: [],
  FAILED: ["RECEIVED"]
};

export function assertTransition(from: FeedbackStatus, to: FeedbackStatus): void {
  if (!allowedTransitions[from].includes(to)) {
    throw new Error(`Invalid feedback status transition: ${from} -> ${to}`);
  }
}
