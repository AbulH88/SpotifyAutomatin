import { config } from "./config.js";
import { fetch as undiciFetch, ProxyAgent } from "undici";

const CHECK_URL = "https://api.ipify.org?format=json";
const CHECK_TIMEOUT_MS = 10000;

function parseProxyEntry(raw, group = "default") {
  if (!raw) return null;
  let normalized = raw.trim();
  
  // Handle host:port:user:pass format
  const parts = normalized.split(':');
  if (parts.length === 4) {
    const [host, port, user, pass] = parts;
    normalized = `http://${user}:${pass}@${host}:${port}`;
  } else if (parts.length === 2) {
    // Handle host:port (no auth)
    const [host, port] = parts;
    normalized = `http://${host}:${port}`;
  }

  try {
    const url = new URL(normalized);
    return {
      id: normalized,
      raw: normalized,
      server: `${url.protocol}//${url.host}`,
      username: url.username || undefined,
      password: url.password || undefined,
      group,
      enabled: true,
      verifyStatus: "unchecked",
      verifyIp: null,
      verifyLatencyMs: null,
      verifiedAt: null,
      failCount: 0,
      blockedUntil: 0,
    };
  } catch (e) {
    console.error(`[ProxyManager] Failed to parse proxy: ${raw} -> ${normalized}`, e.message);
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
        (p.ipData?.score >= 80) && // Strict Quality check
        (group == null || p.group === group),
    );
    if (!pool.length) return null;
    const idx = this.currentIndex % pool.length;
    this.currentIndex += 1;
    return pool[idx];
  }

  getAvailableCount(group = null) {
    const now = Date.now();
    return this.proxies.filter(
      (p) =>
        p.enabled &&
        p.blockedUntil <= now &&
        (p.ipData?.score >= 80) &&
        (group == null || p.group === group),
    ).length;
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

  clearAll() {
    this.proxies = [];
    this.currentIndex = 0;
    return true;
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
      console.log(`[ProxyTest] --- Starting Check for: ${p.raw} ---`);
      const dispatcher = new ProxyAgent({
        uri: p.raw,
        connectTimeout: 15000,
        headersTimeout: 15000,
      });

      // STAGE 1: Pure Connectivity Check (Very lenient service)
      console.log(`[ProxyTest] Stage 1: Connectivity check...`);
      const connRes = await undiciFetch("http://api.ipify.org?format=json", {
        dispatcher,
        headers: { 'User-Agent': 'curl/7.64.1' },
        signal: AbortSignal.timeout(15000)
      });
      
      if (!connRes.ok) throw new Error(`Connectivity failed: ${connRes.status}`);
      const connData = await connRes.json();
      const ip = connData.ip;
      console.log(`[ProxyTest] Stage 1 Success! IP: ${ip}`);

      // STAGE 2: Attempt Quality Check (Might be blocked, that's okay)
      console.log(`[ProxyTest] Stage 2: Quality scoring...`);
      let score = 70; // Base score for working proxy
      let ipData = { country: '??', isp: 'Unknown', isHosting: false, score: 70 };

      try {
        const qualRes = await undiciFetch(`http://ip-api.com/json/${ip}?fields=status,message,countryCode,isp,hosting,proxy`, {
          // We DON'T use the dispatcher here, we call it directly from the server 
          // to avoid proxy-based blocks on stage 2
          signal: AbortSignal.timeout(5000)
        });
        
        if (qualRes.ok) {
          const data = await qualRes.json();
          if (data.status === 'success') {
            score = 100;
            if (data.hosting) score -= 40;
            if (data.proxy) score -= 20;
            
            ipData = {
              country: data.countryCode,
              isp: data.isp,
              isHosting: data.hosting,
              score: score
            };
            console.log(`[ProxyTest] Stage 2 Success! Score: ${score}%`);
          }
        }
      } catch (e) {
        console.log(`[ProxyTest] Stage 2 skipped/failed (using basic info): ${e.message}`);
      }

      p.verifyStatus = "ok";
      p.verifyIp = ip;
      p.verifyLatencyMs = Date.now() - start;
      p.verifiedAt = new Date().toISOString();
      p.ipData = ipData;

      return { ok: true, ip, score: ipData.score };
    } catch (err) {
      console.error(`[ProxyTest] CRITICAL FAILURE for ${p.raw}: ${err.message}`);
      p.verifyStatus = "failed";
      p.verifyLatencyMs = Date.now() - start;
      p.verifiedAt = new Date().toISOString();
      return { ok: false, error: err.message };
    }
  }

  async verifyAll() {
    const results = [];
    const batchSize = 5;
    
    for (let i = 0; i < this.proxies.length; i += batchSize) {
      const batch = this.proxies.slice(i, i + batchSize);
      console.log(`[ProxyManager] Verifying batch ${Math.floor(i/batchSize) + 1}...`);
      
      const batchResults = await Promise.all(
        batch.map((p) => this.verifyOne(p.raw))
      );
      
      results.push(...batchResults);
      
      // Wait 1 second between batches to respect rate limits
      if (i + batchSize < this.proxies.length) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
    
    return results;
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
        ipData: p.ipData || null,
        failCount: p.failCount,
        blocked: p.blockedUntil > now,
        blockedUntil:
          p.blockedUntil > now ? new Date(p.blockedUntil).toISOString() : null,
      }));
  }
}

export const proxyManager = new ProxyManager();
