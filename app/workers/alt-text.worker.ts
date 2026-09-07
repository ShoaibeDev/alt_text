import { Worker } from "bullmq";
import type { AltTextQueueJobResult } from "../lib/alt-text-job-processor.server";
import {
  ALT_TEXT_QUEUE_NAME,
  createWorkerConnection,
  type AltTextQueueJobData,
} from "../lib/queue.server";

const connection = createWorkerConnection();
const concurrency = Math.max(1, Number(process.env.ALT_TEXT_WORKER_CONCURRENCY ?? 1) || 1);

const worker = new Worker<AltTextQueueJobData, AltTextQueueJobResult>(
  ALT_TEXT_QUEUE_NAME,
  async (job) => {
    // Loading the processor only when work arrives lets the Redis listener run
    // independently. Actual processing still requires the normal Shopify env.
    const { processAltTextJob } = await import("../lib/alt-text-job-processor.server");
    return processAltTextJob(job);
  },
  { connection, concurrency },
);

worker.on("ready", () => {
  console.log(`[alt-text-worker] Listening on ${ALT_TEXT_QUEUE_NAME} with concurrency ${concurrency}.`);
});

worker.on("completed", (job) => {
  console.log(`[alt-text-worker] Completed queue job ${job.id}.`);
});

worker.on("failed", (job, error) => {
  console.error(`[alt-text-worker] Queue job ${job?.id ?? "unknown"} failed:`, error.message);
});

worker.on("error", (error) => {
  console.error("[alt-text-worker] Worker error:", error);
});

async function shutdown(signal: string) {
  console.log(`[alt-text-worker] ${signal} received; finishing active work before shutdown.`);
  await worker.close();
  connection.disconnect();
  process.exit(0);
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
