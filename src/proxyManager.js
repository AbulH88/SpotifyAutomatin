import { config } from "./config.js";
import { fetch as undiciFetch, ProxyAgent } from "undici";
import { dbGetProxies, dbUpsertProxy, dbDeleteProxy, dbClearAllProxies } from "./db.js";

const CHECK_TIMEOUT_MS = 15000;

function parseProxyEntry(raw, group = "default") {
  if (!raw) return null;
  let normalized = raw.trim();
  
  const parts = normalized.split(':');
  if (parts.length === 4) {
    const [host, port, user, pass] = parts;
    normalized = `http://${user}:${pass}@${host}:${port}`;
  } else if (parts.length === 2) {
    const [host, port] = parts;
    normalized = `http://${host}:${port}`;
  }

  try {
    const url = new URL(normalized);
    return {
      url: normalized,
      server: `${url.protocol}//${url.host}`,
      username: url.username || undefined,
      password: url.password || undefined,
      groupName: group,
      enabled: true,
      verifyStatus: "unchecked",
      verifyIp: null,
      verifyLatencyMs: null,
      verifiedAt: null,
      failCount: 0,
      blockedUntil: 0,
      ipData: null
    };
  } catch (e) {
    return null;
  }
}

export class ProxyManager {
  constructor() {
    this.proxies = [];
    this.currentIndex = 0;
  }

  async syncFromDb() {
    const rows = await dbGetProxies();
    this.proxies = rows.map(r => ({
      raw: r.url,
      url: r.url,
      server: new URL(r.url).origin,
      username: new URL(r.url).username || undefined,
      password: new URL(r.url).password || undefined,
      group: r.group_name,
      groupName: r.group_name,
      enabled: r.enabled,
      verifyStatus: r.verify_status,
      verifyIp: r.verify_ip,
      verifyLatencyMs: r.verify_latency_ms,
      ipData: r.ip_data,
      failCount: r.fail_count,
      blockedUntil: parseInt(r.blocked_until || 0),
      verifiedAt: r.verified_at
    }));
  }

  async add(raw, group = "default") {
    const p = parseProxyEntry(raw, group);
    if (!p) return { ok: false, error: "Invalid proxy format" };
    await dbUpsertProxy(p);
    await this.syncFromDb();
    return { ok: true };
  }

  async addBulk(lines, group = "default") {
    for (const line of lines) {
      const p = parseProxyEntry(line, group);
      if (p) await dbUpsertProxy(p);
    }
    await this.syncFromDb();
  }

  async remove(url) {
    await dbDeleteProxy(url);
    await this.syncFromDb();
  }

  async clearAll() {
    await dbClearAllProxies();
    await this.syncFromDb();
  }

  async setEnabled(url, enabled) {
    await this.syncFromDb();
    const p = this.proxies.find(px => px.url === url);
    if (p) {
      p.enabled = enabled;
      await dbUpsertProxy(p);
    }
    await this.syncFromDb();
  }

  async setGroup(url, group) {
    await this.syncFromDb();
    const p = this.proxies.find(px => px.url === url);
    if (p) {
      p.groupName = group;
      await dbUpsertProxy(p);
    }
    await this.syncFromDb();
  }

  async markSuccess(proxy) {
    await this.syncFromDb();
    const p = this.proxies.find(px => px.url === proxy.url);
    if (p) {
      p.failCount = 0;
      await dbUpsertProxy(p);
    }
  }

  async markFailure(proxy) {
    await this.syncFromDb();
    const p = this.proxies.find(px => px.url === proxy.url);
    if (p) {
      p.failCount += 1;
      if (p.failCount >= config.proxyFailThreshold) {
        p.blockedUntil = Date.now() + config.proxyCooldownMs;
      }
      await dbUpsertProxy(p);
    }
  }

  async pick(group = null) {
    await this.syncFromDb();
    const now = Date.now();
    const pool = this.proxies.filter(
      (p) =>
        p.enabled &&
        p.blockedUntil <= now &&
        (p.ipData?.score >= 80) && 
        (group == null || p.group === group),
    );
    if (!pool.length) return null;
    const idx = this.currentIndex % pool.length;
    this.currentIndex += 1;
    return pool[idx];
  }

  async getAvailableCount(group = null) {
    await this.syncFromDb();
    const now = Date.now();
    return this.proxies.filter(
      (p) =>
        p.enabled &&
        p.blockedUntil <= now &&
        (p.ipData?.score >= 80) &&
        (group == null || p.group === group),
    ).length;
  }

  async verifyOne(url) {
    await this.syncFromDb();
    const p = this.proxies.find(px => px.url === url);
    if (!p) return { ok: false };
    
    const start = Date.now();
    try {
      const dispatcher = new ProxyAgent({ uri: p.url, connectTimeout: 15000 });
      const connRes = await undiciFetch("http://api.ipify.org?format=json", {
        dispatcher,
        headers: { 'User-Agent': 'curl/7.64.1' },
        signal: AbortSignal.timeout(15000)
      });
      
      if (!connRes.ok) throw new Error("Conn failed");
      const { ip } = await connRes.json();

      let score = 70;
      let ipData = { country: '??', isp: 'Unknown', isHosting: false, score: 70 };

      try {
        const qualRes = await undiciFetch(`http://ip-api.com/json/${ip}?fields=status,countryCode,isp,hosting,proxy`);
        const data = await qualRes.json();
        if (data.status === 'success') {
          score = 100;
          if (data.hosting) score -= 40;
          if (data.proxy) score -= 20;
          ipData = { country: data.countryCode, isp: data.isp, isHosting: data.hosting, score };
        }
      } catch {}

      p.verifyStatus = "ok";
      p.verifyIp = ip;
      p.verifyLatencyMs = Date.now() - start;
      p.verifiedAt = new Date().toISOString();
      p.ipData = ipData;

      await dbUpsertProxy(p);
      return { ok: true, score };
    } catch (err) {
      p.verifyStatus = "failed";
      await dbUpsertProxy(p);
      return { ok: false };
    }
  }

  async verifyAll() {
    await this.syncFromDb();
    for (let i = 0; i < this.proxies.length; i += 5) {
      const batch = this.proxies.slice(i, i + 5);
      await Promise.all(batch.map(p => this.verifyOne(p.url)));
      if (i + 5 < this.proxies.length) await new Promise(r => setTimeout(r, 1000));
    }
  }

  list(group = null) {
    const now = Date.now();
    return this.proxies
      .filter(p => group == null || p.group === group)
      .map(p => ({
        ...p,
        blocked: p.blockedUntil > now,
        blockedUntil: p.blockedUntil > now ? new Date(p.blockedUntil).toISOString() : null
      }));
  }

  groups() {
    return [...new Set(this.proxies.map(p => p.group))];
  }
}

export const proxyManager = new ProxyManager();
await proxyManager.syncFromDb();
