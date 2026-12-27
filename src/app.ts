import express, { type Response } from "express";
import { FeedbackRepository } from "./db.js";
import { type Feedback } from "./types.js";

export interface FeedbackPublisher {
  publish(id: number): Promise<void>;
}

export function createApp(repository: FeedbackRepository, publisher: FeedbackPublisher) {
  const app = express();
  app.use(express.json({ limit: "32kb" }));

  async function publish(feedback: Feedback, status: number, res: Response): Promise<void> {
    try {
      await publisher.publish(feedback.id);
    } catch {
      res.status(503).json({ error: "Could not queue feedback", id: feedback.id });
      return;
    }
    res.status(status).json(feedback);
  }

  app.post("/feedback", async (req, res) => {
    const content = req.body?.content;
    if (typeof content !== "string" || content.trim().length === 0) {
      res.status(400).json({ error: "content must be a non-empty string" });
      return;
    }

    await publish(repository.create(content.trim()), 201, res);
  });

  app.get("/feedback", (_req, res) => {
    res.json(repository.list());
  });

  app.post("/feedback/:id/retry", async (req, res) => {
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
    await publish(repository.getById(id)!, 202, res);
  });

  app.post("/feedback/:id/republish", async (req, res) => {
    const feedback = repository.getById(Number(req.params.id));
    if (!feedback) {
      res.status(404).json({ error: "feedback not found" });
      return;
    }
    if (feedback.status !== "RECEIVED") {
      res.status(409).json({ error: "only RECEIVED feedback can be republished" });
      return;
    }

    await publish(feedback, 202, res);
  });

  return app;
}
