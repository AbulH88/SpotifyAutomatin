import { Queue } from "bullmq";
import IORedis from "ioredis";
import { config } from "./config.js";

export const redis = new IORedis(config.redisUrl, {
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
});

export const queue = new Queue(config.queueName, {
  connection: redis,
});

export const defaultJobOptions = {
  attempts: config.jobAttempts,
  backoff: {
    type: "exponential",
    delay: config.jobBackoffMs,
  },
  removeOnComplete: 1000,
  removeOnFail: 2000,
};
