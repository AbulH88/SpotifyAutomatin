import express from "express";
import cors from "cors";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { defaultJobOptions, queue } from "./queue.js";
import { createJobRecord, getJobById, getJobs, initDb } from "./db.js";
import { proxyManager } from "./proxyManager.js";

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/api/jobs", async (req, res) => {
  const { targetUrl, username, password, selectors, postLoginWaitMs } =
    req.body ?? {};

  if (!targetUrl) {
    return res.status(400).json({ error: "targetUrl is required" });
  }

  const id = randomUUID();

  const payload = {
    targetUrl,
    username,
    password,
    selectors,
    postLoginWaitMs,
  };

  await createJobRecord({
    id,
    targetUrl,
    username,
    action: "login",
  });

  await queue.add("website-login", payload, {
    ...defaultJobOptions,
    jobId: id,
  });

  return res.status(202).json({ id, status: "queued" });
});

app.get("/api/jobs", async (req, res) => {
  const limit = Number.parseInt(req.query.limit ?? "100", 10);
  const jobs = await getJobs(Number.isFinite(limit) ? limit : 100);
  res.json(jobs);
});

app.get("/api/jobs/:id", async (req, res) => {
  const job = await getJobById(req.params.id);
  if (!job) {
    return res.status(404).json({ error: "Job not found" });
  }
  return res.json(job);
});

// ── PROXY ENDPOINTS ──
app.get("/api/proxies", (req, res) => {
  const { group } = req.query;
  res.json({
    proxies: proxyManager.list(group ?? null),
    groups: proxyManager.groups(),
  });
});

app.post("/api/proxies", (req, res) => {
  const { url, group = "default" } = req.body ?? {};
  if (!url || typeof url !== "string") {
    return res.status(400).json({ error: "url is required" });
  }
  const result = proxyManager.add(url, group);
  if (!result.ok) return res.status(409).json({ error: result.error });
  return res
    .status(201)
    .json({
      ok: true,
      proxies: proxyManager.list(),
      groups: proxyManager.groups(),
    });
});

app.post("/api/proxies/bulk", (req, res) => {
  const { lines, group = "default" } = req.body ?? {};
  if (!Array.isArray(lines) || !lines.length) {
    return res.status(400).json({ error: "lines array is required" });
  }
  const results = proxyManager.addBulk(lines, group);
  return res.json({
    results,
    proxies: proxyManager.list(),
    groups: proxyManager.groups(),
  });
});

app.post("/api/proxies/verify", async (req, res) => {
  const { url } = req.body ?? {};
  if (url) {
    const result = await proxyManager.verifyOne(url);
    return res.json({ ...result, proxies: proxyManager.list() });
  }
  const results = await proxyManager.verifyAll();
  return res.json({ results, proxies: proxyManager.list() });
});

app.patch("/api/proxies", (req, res) => {
  const { url, enabled, group } = req.body ?? {};
  if (!url) return res.status(400).json({ error: "url is required" });
  if (enabled !== undefined) proxyManager.setEnabled(url, Boolean(enabled));
  if (group !== undefined) proxyManager.setGroup(url, group);
  return res.json({
    ok: true,
    proxies: proxyManager.list(),
    groups: proxyManager.groups(),
  });
});

app.delete("/api/proxies", (req, res) => {
  const { url } = req.body ?? {};
  if (!url) return res.status(400).json({ error: "url is required" });
  const removed = proxyManager.remove(url);
  if (!removed) return res.status(404).json({ error: "Proxy not found" });
  return res.json({
    ok: true,
    proxies: proxyManager.list(),
    groups: proxyManager.groups(),
  });
});

await initDb();

app.listen(config.port, () => {
  console.log(`API listening on port ${config.port}`);
});
