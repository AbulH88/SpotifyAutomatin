import { config } from "./config.js";
import { fetch as undiciFetch, ProxyAgent } from "undici";

const CHECK_URL = "https://api.ipify.org?format=json";
const CHECK_TIMEOUT_MS = 10000;

function parseProxyEntry(raw, group = "default") {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    return {
      id: raw.trim(),
      raw: raw.trim(),
      server: `${url.protocol}//${url.host}`,
      username: url.username || undefined,
      password: url.password || undefined,
      group,
      enabled: true,
      verifyStatus: "unchecked", // unchecked | ok | failed
      verifyIp: null,
      verifyLatencyMs: null,
      verifiedAt: null,
      failCount: 0,
      blockedUntil: 0,
    };
  } catch {
    return null;
  }
}

export class ProxyManager {
  constructor() {
    this.currentIndex = 0;
    this.proxies = config.proxyList
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => parseProxyEntry(x))
      .filter(Boolean);
  }

  hasProxies() {
    return this.proxies.some((p) => p.enabled);
  }

  pick(group = null) {
    const now = Date.now();
    const pool = this.proxies.filter(
      (p) =>
        p.enabled &&
        p.blockedUntil <= now &&
        (group == null || p.group === group),
    );
    if (!pool.length) return null;
    const idx = this.currentIndex % pool.length;
    this.currentIndex += 1;
    return pool[idx];
  }

  markFailure(proxy) {
    if (!proxy) return;
    proxy.failCount += 1;
    if (proxy.failCount >= config.proxyFailThreshold) {
      proxy.blockedUntil = Date.now() + config.proxyCooldownMs;
      proxy.failCount = 0;
    }
  }

  markSuccess(proxy) {
    if (!proxy) return;
    proxy.failCount = 0;
    proxy.blockedUntil = 0;
  }

  add(raw, group = "default") {
    const entry = parseProxyEntry(raw, group);
    if (!entry) return { ok: false, error: "Invalid proxy URL" };
    if (this.proxies.some((p) => p.raw === entry.raw)) {
      return { ok: false, error: "Proxy already exists" };
    }
    this.proxies.push(entry);
    return { ok: true };
  }

  addBulk(lines, group = "default") {
    const results = [];
    for (const line of lines) {
      const raw = line.trim();
      if (!raw || raw.startsWith("#")) continue;
      const r = this.add(raw, group);
      results.push({ url: raw, ...r });
    }
    return results;
  }

  remove(raw) {
    const before = this.proxies.length;
    this.proxies = this.proxies.filter((p) => p.raw !== raw.trim());
    return this.proxies.length < before;
  }

  setEnabled(raw, enabled) {
    const p = this.proxies.find((p) => p.raw === raw.trim());
    if (!p) return false;
    p.enabled = enabled;
    return true;
  }

  setGroup(raw, group) {
    const p = this.proxies.find((p) => p.raw === raw.trim());
    if (!p) return false;
    p.group = group;
    return true;
  }

  async verifyOne(raw) {
    const p = this.proxies.find((px) => px.raw === raw.trim());
    if (!p) return { ok: false, error: "Proxy not found" };

    const start = Date.now();
    try {
      const dispatcher = new ProxyAgent({
        uri: p.raw,
        connectTimeout: CHECK_TIMEOUT_MS,
        headersTimeout: CHECK_TIMEOUT_MS,
      });

      const res = await undiciFetch(CHECK_URL, {
        dispatcher,
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });

      const data = await res.json();
      p.verifyStatus = "ok";
      p.verifyIp = data.ip ?? null;
      p.verifyLatencyMs = Date.now() - start;
      p.verifiedAt = new Date().toISOString();
      return { ok: true, ip: p.verifyIp, latencyMs: p.verifyLatencyMs };
    } catch (err) {
      p.verifyStatus = "failed";
      p.verifyLatencyMs = Date.now() - start;
      p.verifiedAt = new Date().toISOString();
      return { ok: false, error: err.message };
    }
  }

  async verifyAll() {
    return Promise.all(this.proxies.map((p) => this.verifyOne(p.raw)));
  }

  groups() {
    return [...new Set(this.proxies.map((p) => p.group))];
  }

  list(group = null) {
    const now = Date.now();
    return this.proxies
      .filter((p) => group == null || p.group === group)
      .map((p) => ({
        url: p.raw,
        server: p.server,
        group: p.group,
        enabled: p.enabled,
        verifyStatus: p.verifyStatus,
        verifyIp: p.verifyIp,
        verifyLatencyMs: p.verifyLatencyMs,
        verifiedAt: p.verifiedAt,
        failCount: p.failCount,
        blocked: p.blockedUntil > now,
        blockedUntil:
          p.blockedUntil > now ? new Date(p.blockedUntil).toISOString() : null,
      }));
  }
}

export const proxyManager = new ProxyManager();
