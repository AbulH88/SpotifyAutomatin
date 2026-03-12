import { Worker } from "bullmq";
import { config } from "./config.js";
import { redis } from "./queue.js";
import { setJobStatus, initDb } from "./db.js";
import { BrowserPool } from "./browserPool.js";
import { proxyManager } from "./proxyManager.js";
import { runWebsiteAction } from "./automation.js";

const browserPool = new BrowserPool();

await initDb();

const worker = new Worker(
  config.queueName,
  async (job) => {
    const proxy = proxyManager.pick();
    const attemptsMade = job.attemptsMade + 1;

    await setJobStatus(job.id, "running", { attemptsMade, error: null });

    try {
      const contextOptions = {};
      if (proxy) {
        contextOptions.proxy = {
          server: proxy.server,
          username: proxy.username,
          password: proxy.password,
        };
      }

      const result = await browserPool.runWithContext(
        contextOptions,
        async (page) => runWebsiteAction(page, job.data),
      );

      if (proxy) proxyManager.markSuccess(proxy);

      await setJobStatus(job.id, "completed", {
        attemptsMade,
        result,
        error: null,
      });

      return result;
    } catch (error) {
      if (proxy) proxyManager.markFailure(proxy);
      await setJobStatus(job.id, "retrying", {
        attemptsMade,
        error: error.message,
      });
      throw error;
    }
  },
  {
    concurrency: config.workerConcurrency,
    connection: redis,
  },
);

worker.on("failed", async (job, err) => {
  if (!job) return;

  const noMoreRetries =
    job.attemptsMade >= (job.opts.attempts ?? config.jobAttempts);
  if (noMoreRetries) {
    await setJobStatus(job.id, "failed", {
      attemptsMade: job.attemptsMade,
      error: err.message,
    });
  }
});

worker.on("error", (error) => {
  console.error("Worker error:", error);
});

process.on("SIGTERM", async () => {
  await worker.close();
  await browserPool.close();
  process.exit(0);
});

console.log(
  `Worker started. Queue=${config.queueName}, concurrency=${config.workerConcurrency}, pool=${config.browserPoolSize}`,
);
