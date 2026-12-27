import { Kafka, type Producer } from "kafkajs";
import { type FeedbackPublisher } from "./app.js";

export const feedbackTopic = process.env.KAFKA_TOPIC ?? "feedback.received";

export function createKafka() {
  return new Kafka({
    clientId: "feedback-insights",
    brokers: (process.env.KAFKA_BROKERS ?? "127.0.0.1:9092").split(",").map((broker) => broker.trim()),
    connectionTimeout: 3_000,
    requestTimeout: 5_000,
    retry: { retries: 2 }
  });
}

export class KafkaFeedbackPublisher implements FeedbackPublisher {
  private connection?: Promise<void>;

  constructor(private readonly producer: Producer) {}

  async publish(id: number): Promise<void> {
    this.connection ??= this.producer.connect().catch((error: unknown) => {
      this.connection = undefined;
      throw error;
    });
    await this.connection;
    const value = String(id);
    await this.producer.send({
      topic: feedbackTopic,
      acks: -1,
      messages: [{ key: value, value }]
    });
  }
}
