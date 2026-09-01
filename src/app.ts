import express from "express";
import { FeedbackRepository } from "./db.js";
import { AnalysisQueue } from "./queue.js";

export function createApp(repository: FeedbackRepository, queue: AnalysisQueue) {
  const app = express();
  app.use(express.json({ limit: "32kb" }));

  app.post("/feedback", (req, res) => {
    const content = req.body?.content;
    if (typeof content !== "string" || content.trim().length === 0) {
      res.status(400).json({ error: "content must be a non-empty string" });
      return;
    }

    const feedback = repository.create(content.trim());
    queue.enqueue(feedback.id);
    res.status(201).json(feedback);
  });

  app.get("/feedback", (_req, res) => {
    res.json(repository.list());
  });

  app.post("/feedback/:id/retry", (req, res) => {
    const id = Number(req.params.id);
    const feedback = repository.getById(id);
    if (!feedback) {
      res.status(404).json({ error: "feedback not found" });
      return;
    }
    if (feedback.status !== "FAILED") {
      res.status(409).json({ error: "only FAILED feedback can be retried" });
      return;
    }

    repository.updateStatus(id, "RECEIVED", null);
    queue.enqueue(id);
    res.status(202).json(repository.getById(id));
  });

  return app;
}
