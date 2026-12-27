import "dotenv/config";
import { createApp } from "./app.js";
import { createDatabase, FeedbackRepository } from "./db.js";
import { createKafka, KafkaFeedbackPublisher } from "./kafka.js";

const database = createDatabase(process.env.DATABASE_PATH ?? "./data/feedback.sqlite");
const repository = new FeedbackRepository(database);
const producer = createKafka().producer({ allowAutoTopicCreation: false });
const app = createApp(repository, new KafkaFeedbackPublisher(producer));
const port = Number(process.env.PORT ?? 3000);
const host = "127.0.0.1";

const server = app.listen(port, host, () => {
  console.log(`Feedback API listening on http://${host}:${port}`);
});

function shutdown() {
  server.close(async () => {
    try {
      await producer.disconnect();
    } finally {
      database.close();
    }
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
