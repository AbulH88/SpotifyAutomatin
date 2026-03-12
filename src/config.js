import dotenv from "dotenv";

dotenv.config();

function asInt(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function asBool(value, fallback) {
  if (value == null) return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

export const config = {
  port: asInt(process.env.PORT, 4000),
  databaseUrl:
    process.env.DATABASE_URL ?? "postgres://app:app@localhost:5432/app",
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  queueName: process.env.QUEUE_NAME ?? "web-actions",
  workerConcurrency: asInt(process.env.WORKER_CONCURRENCY, 8),
  jobAttempts: asInt(process.env.JOB_ATTEMPTS, 3),
  jobBackoffMs: asInt(process.env.JOB_BACKOFF_MS, 3000),
  headless: asBool(process.env.HEADLESS, true),
  browserPoolSize: asInt(process.env.BROWSER_POOL_SIZE, 3),
  proxyList: (process.env.PROXY_LIST ?? "").trim(),
  proxyFailThreshold: asInt(process.env.PROXY_FAIL_THRESHOLD, 3),
  proxyCooldownMs: asInt(process.env.PROXY_COOLDOWN_MS, 60000),
};
