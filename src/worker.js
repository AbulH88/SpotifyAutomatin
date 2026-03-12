import { Worker } from "bullmq";
import { config } from "./config.js";
import { redis } from "./queue.js";
import { setJobStatus, initDb, saveAccount } from "./db.js";
import { BrowserPool } from "./browserPool.js";
import { proxyManager } from "./proxyManager.js";
import {
  runWebsiteAction,
  createSpotifyAccount,
  playSpotifyTrack,
} from "./automation.js";

const browserPool = new BrowserPool();

await initDb();

// Load initial concurrency from Redis if it exists
const initialConcurrency = (await redis.get("config:workerConcurrency")) || config.workerConcurrency;

const worker = new Worker(
  config.queueName,
  async (job) => {
    const { proxyGroup } = job.data;
    const proxy = proxyManager.pick(proxyGroup || null);
    
    // Safety check: Never run without a valid proxy
    if (!proxy) {
      throw new Error(`No available proxies with Score > 80% found in group: ${proxyGroup || 'default'}`);
    }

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
        async (page) => {
          try {
            if (job.name === "spotify-signup") {
              const signupResult = await createSpotifyAccount(page, job.data);
              await saveAccount({
                email: signupResult.email,
                password: job.data.password,
                displayName: signupResult.username,
                platform: "spotify",
                groupName: job.data.userGroup,
              });
              return signupResult;
            }
            if (job.name === "spotify-play") {
              return await playSpotifyTrack(page, job.data);
            }
            return await runWebsiteAction(page, job.data);
          } catch (e) {
            // Take screenshot on inner failure
            const ss = await page.screenshot({ type: 'jpeg', quality: 50 }).catch(() => null);
            e.screenshot = ss ? ss.toString('base64') : null;
            throw e;
          }
        },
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
        screenshot: error.screenshot || null,
      });
      throw error;
    }
  },
  {
    concurrency: parseInt(initialConcurrency),
    connection: redis,
  },
);

// LISTEN FOR DYNAMIC UPDATES
const subClient = redis.duplicate();
await subClient.connect().catch(() => {}); // handle potential connection error
subClient.subscribe("config-updates", (err) => {
  if (err) console.error("PubSub error:", err);
});

subClient.on("message", (channel, message) => {
  if (channel === "config-updates") {
    try {
      const data = JSON.parse(message);
      if (data.workerConcurrency) {
        console.log(`Updating worker concurrency to: ${data.workerConcurrency}`);
        worker.concurrency = parseInt(data.workerConcurrency);
      }
    } catch (e) {
      console.error("Failed to parse config update:", e);
    }
  }
});

worker.on("failed", async (job, err) => {
  if (!job) return;
  const noMoreRetries = job.attemptsMade >= (job.opts.attempts ?? config.jobAttempts);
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
  await subClient.quit();
  await worker.close();
  await browserPool.close();
  process.exit(0);
});

console.log(
  `Worker started. Queue=${config.queueName}, concurrency=${initialConcurrency}, pool=${config.browserPoolSize}`,
);
