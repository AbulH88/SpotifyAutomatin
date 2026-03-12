import express from "express";
import cors from "cors";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { faker } from "@faker-js/faker";
import { config } from "./config.js";
import { defaultJobOptions, queue, redis } from "./queue.js";
import {
  createJobRecord,
  getJobById,
  getJobs,
  initDb,
  getAccounts,
  saveAccount,
  getAccountGroups,
  deleteJobs,
} from "./db.js";
import { proxyManager } from "./proxyManager.js";

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/config", async (req, res) => {
  const redisConcurrency = await redis.get("config:workerConcurrency");
  res.json({
    workerConcurrency: redisConcurrency ? parseInt(redisConcurrency) : config.workerConcurrency,
    browserPoolSize: config.browserPoolSize,
    jobAttempts: config.jobAttempts,
    headless: config.headless,
  });
});

app.get("/api/system", async (req, res) => {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const cpuCores = os.cpus().length;
  
  res.json({
    totalMemGB: (totalMem / (1024 ** 3)).toFixed(2),
    freeMemGB: (freeMem / (1024 ** 3)).toFixed(2),
    cpuCores,
    suggestedMaxThreads: Math.floor(cpuCores * 0.7),
    suggestedMaxMemGB: (totalMem * 0.7 / (1024 ** 3)).toFixed(2)
  });
});

app.post("/api/system/concurrency", async (req, res) => {
  const { concurrency } = req.body;
  const num = parseInt(concurrency);
  if (!num || num < 1) return res.status(400).json({ error: "Invalid concurrency" });
  
  await redis.set("config:workerConcurrency", num);
  await redis.publish("config-updates", JSON.stringify({ workerConcurrency: num }));
  
  res.json({ ok: true, newConcurrency: num });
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

app.post("/api/jobs/spotify-signup", async (req, res) => {
  const {
    count = 1,
    gender = "male",
    day = 1,
    month = "01",
    year = 1990,
    proxyGroup = "default",
    userGroup = "default",
  } = req.body ?? {};

  // ENFORCE PROXY RATIO: Check available proxies first
  const availableProxies = await proxyManager.getAvailableCount(proxyGroup);
  if (availableProxies === 0) {
    return res.status(400).json({ error: `Zero active proxies with Score > 80% found in group '${proxyGroup}'` });
  }
  if (count > availableProxies) {
    return res.status(400).json({ error: `Insufficient proxies. You requested ${count} accounts but only ${availableProxies} high-quality proxies are available in group '${proxyGroup}'.` });
  }

  const jobIds = [];

  for (let i = 0; i < count; i += 1) {
    const id = randomUUID();
    
    // Generate REALISTIC data using Faker
    const firstName = faker.person.firstName(gender === 'male' ? 'male' : 'female');
    const lastName = faker.person.lastName();
    const email = faker.internet.email({ firstName, lastName, provider: 'gmail.com' }).toLowerCase();
    const username = `${firstName} ${lastName}`;
    const password = faker.internet.password({ length: 14, memorable: true, pattern: /[A-Z0-9]/ }) + "1a!";

    const payload = {
      email,
      password,
      username,
      gender,
      day,
      month,
      year,
      proxyGroup,
      userGroup,
    };

    await createJobRecord({
      id,
      targetUrl: "https://www.spotify.com/signup",
      username: email,
      action: "spotify-signup",
    });

    console.log(`[API] Queued signup job: ${id} for ${email}`);

    await queue.add("spotify-signup", payload, {
      ...defaultJobOptions,
      jobId: id,
    });

    jobIds.push(id);
  }

  return res.status(202).json({ ids: jobIds, status: "queued", count });
});

app.post("/api/jobs/spotify-play", async (req, res) => {
  const {
    targetUrl,
    count = 1,
    proxyGroup = "default",
    userGroup = "default",
    durationSec = 35,
  } = req.body ?? {};

  if (!targetUrl) {
    return res.status(400).json({ error: "targetUrl is required" });
  }

  // ENFORCE PROXY RATIO
  const availableProxies = await proxyManager.getAvailableCount(proxyGroup);
  if (availableProxies === 0) {
    return res.status(400).json({ error: `Zero active proxies with Score > 80% found in group '${proxyGroup}'` });
  }
  if (count > availableProxies) {
    return res.status(400).json({ error: `Insufficient proxies. You requested ${count} plays but only ${availableProxies} high-quality proxies are available in group '${proxyGroup}'.` });
  }

  // Fetch accounts from the specific group
  const accounts = await getAccounts(count, userGroup);

  if (accounts.length === 0) {
    return res.status(404).json({ error: "No accounts found in this user group" });
  }

  const jobIds = [];
  const actualCount = Math.min(count, accounts.length);

  for (let i = 0; i < actualCount; i += 1) {
    const account = accounts[i];
    const id = randomUUID();

    const payload = {
      targetUrl,
      username: account.email,
      password: account.password,
      proxyGroup,
      durationMs: durationSec * 1000,
    };

    await createJobRecord({
      id,
      targetUrl,
      username: account.email,
      action: "spotify-play",
    });

    console.log(`[API] Queued play job: ${id} for ${account.email}`);

    await queue.add("spotify-play", payload, {
      ...defaultJobOptions,
      jobId: id,
    });

    jobIds.push(id);
  }

  return res.status(202).json({ 
    ids: jobIds, 
    status: "queued", 
    requested: count, 
    queued: actualCount 
  });
});

app.post("/api/accounts/bulk", async (req, res) => {
  const { lines, groupName = "default" } = req.body ?? {};
  if (!Array.isArray(lines)) return res.status(400).json({ error: "Lines array required" });
  
  for (const line of lines) {
    const parts = line.split(':');
    if (parts.length < 2) continue;
    const [email, password, displayName] = parts;
    await saveAccount({
      email: email.trim(),
      password: password.trim(),
      displayName: (displayName || email.split('@')[0]).trim(),
      groupName
    });
  }
  res.json({ ok: true });
});

app.get("/api/accounts", async (req, res) => {
  const limit = Number.parseInt(req.query.limit ?? "100", 10);
  const { group } = req.query;
  const accounts = await getAccounts(limit, group);
  res.json(accounts);
});

app.get("/api/accounts/groups", async (req, res) => {
  const groups = await getAccountGroups();
  res.json({ groups });
});

app.get("/api/accounts/export", async (req, res) => {
  const accounts = await getAccounts(10000); // Export more
  let csv = "ID,Email,Password,Display Name,Platform,Created At\n";
  for (const a of accounts) {
    csv += `${a.id},${a.email},${a.password},${a.display_name},${a.platform},${a.created_at}\n`;
  }
  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", "attachment; filename=accounts.csv");
  res.send(csv);
});

app.get("/api/jobs", async (req, res) => {
  const limit = Number.parseInt(req.query.limit ?? "100", 10);
  const jobs = await getJobs(Number.isFinite(limit) ? limit : 100);
  res.json(jobs);
});

app.delete("/api/jobs", async (req, res) => {
  const { status, action, targetUrl } = req.query;
  await deleteJobs({ status, action, targetUrl });
  res.json({ ok: true });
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
  return res.status(201).json({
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

app.delete("/api/proxies/all", (req, res) => {
  proxyManager.clearAll();
  return res.json({ ok: true, proxies: [], groups: [] });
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
