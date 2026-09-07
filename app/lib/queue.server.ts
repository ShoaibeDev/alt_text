import { Queue } from "bullmq";
import Redis from "ioredis";

export const ALT_TEXT_QUEUE_NAME = "alt-text-generation";

export type AltTextQueueJobData = {
  taskId: string;
  generationJobId: string;
  shop: string;
  imageId: string;
  imageType: "product" | "other";
};

declare global {
  // Reuse producer connections during React Router/Vite development reloads.
  // eslint-disable-next-line no-var
  var altTextQueueRedis: Redis | undefined;
  // eslint-disable-next-line no-var
  var altTextGenerationQueue: Queue<AltTextQueueJobData> | undefined;
}

function requireRedisUrl(): string {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) {
    throw new Error("REDIS_URL is required to enqueue background jobs.");
  }
  return redisUrl;
}

function getProducerConnection(): Redis {
  if (!global.altTextQueueRedis) {
    global.altTextQueueRedis = new Redis(requireRedisUrl(), {
      maxRetriesPerRequest: 1,
      enableReadyCheck: true,
      lazyConnect: true,
    });
  }
  return global.altTextQueueRedis;
}

export function getAltTextQueue(): Queue<AltTextQueueJobData> {
  if (!global.altTextGenerationQueue) {
    global.altTextGenerationQueue = new Queue<AltTextQueueJobData>(ALT_TEXT_QUEUE_NAME, {
      connection: getProducerConnection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 2_000 },
        removeOnComplete: { age: 24 * 60 * 60, count: 1_000 },
        removeOnFail: { age: 7 * 24 * 60 * 60, count: 5_000 },
      },
    });
  }
  return global.altTextGenerationQueue;
}

/** Workers need an unlimited request retry setting for BullMQ's blocking reads. */
export function createWorkerConnection(): Redis {
  return new Redis(requireRedisUrl(), {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });
}
