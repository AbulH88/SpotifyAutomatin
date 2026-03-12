import pg from "pg";
import { config } from "./config.js";

const { Pool } = pg;
export const pool = new Pool({ connectionString: config.databaseUrl });

export async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      target_url TEXT NOT NULL,
      username TEXT,
      action TEXT,
      attempts_made INT NOT NULL DEFAULT 0,
      result JSONB,
      error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS accounts (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      display_name TEXT,
      platform TEXT DEFAULT 'spotify',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS proxies (
      url TEXT PRIMARY KEY,
      group_name TEXT DEFAULT 'default',
      enabled BOOLEAN DEFAULT true,
      verify_status TEXT DEFAULT 'unchecked',
      verify_ip TEXT,
      verify_latency_ms INT,
      ip_data JSONB,
      fail_count INT DEFAULT 0,
      blocked_until BIGINT DEFAULT 0,
      verified_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Migration: Add group_name separately
  try {
    await pool.query(`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS group_name TEXT DEFAULT 'default'`);
    await pool.query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS action TEXT DEFAULT 'login'`);
    await pool.query(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS screenshot TEXT`);
  } catch (e) {
    console.log("[DB] Migration error:", e.message);
  }
  }


export async function saveAccount(account) {
  await pool.query(
    `INSERT INTO accounts (email, password, display_name, platform, group_name) 
     VALUES ($1, $2, $3, $4, $5) 
     ON CONFLICT (email) DO UPDATE SET 
        password = EXCLUDED.password,
        display_name = EXCLUDED.display_name,
        group_name = EXCLUDED.group_name`,
    [
      account.email,
      account.password,
      account.displayName,
      account.platform || "spotify",
      account.groupName || "default",
    ],
  );
}

export async function getAccounts(limit = 100, group = null) {
  let query = `SELECT * FROM accounts`;
  const params = [limit];
  if (group) {
    query += ` WHERE group_name = $2`;
    params.push(group);
  }
  query += ` ORDER BY created_at DESC LIMIT $1`;
  const { rows } = await pool.query(query, params);
  return rows;
}

export async function getAccountGroups() {
  const { rows } = await pool.query(
    `SELECT DISTINCT group_name FROM accounts WHERE group_name IS NOT NULL`,
  );
  return rows.map((r) => r.group_name);
}

export async function createJobRecord(job) {
  await pool.query(
    `INSERT INTO jobs (id, status, target_url, username, action) VALUES ($1, $2, $3, $4, $5)`,
    [
      job.id,
      "queued",
      job.targetUrl,
      job.username ?? null,
      job.action ?? "login",
    ],
  );
}

export async function setJobStatus(id, status, patch = {}) {
  await pool.query(
    `
      UPDATE jobs
      SET
        status = $2,
        attempts_made = COALESCE($3, attempts_made),
        result = COALESCE($4::jsonb, result),
        error = COALESCE($5, error),
        screenshot = COALESCE($6, screenshot),
        updated_at = NOW()
      WHERE id = $1
    `,
    [
      id,
      status,
      patch.attemptsMade ?? null,
      patch.result ? JSON.stringify(patch.result) : null,
      patch.error ?? null,
      patch.screenshot ?? null,
    ],
  );
}

export async function getJobs(limit = 100) {
  const { rows } = await pool.query(
    `SELECT * FROM jobs ORDER BY created_at DESC LIMIT $1`,
    [limit],
  );
  return rows;
}

export async function getJobById(id) {
  const { rows } = await pool.query(`SELECT * FROM jobs WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function deleteJobs(filter = {}) {
  const { status, action, targetUrl } = filter;
  let query = `DELETE FROM jobs WHERE 1=1`;
  const params = [];
  let i = 1;

  if (status) {
    query += ` AND status = $${i++}`;
    params.push(status);
  }
  if (action) {
    query += ` AND action = $${i++}`;
    params.push(action);
  }
  if (targetUrl) {
    query += ` AND target_url = $${i++}`;
    params.push(targetUrl);
  }

  await pool.query(query, params);
}

// ── PROXY DB HELPERS ──
export async function dbGetProxies(group = null) {
  let query = `SELECT * FROM proxies`;
  const params = [];
  if (group) {
    query += ` WHERE group_name = $1`;
    params.push(group);
  }
  const { rows } = await pool.query(query, params);
  return rows;
}

export async function dbUpsertProxy(p) {
  await pool.query(
    `INSERT INTO proxies (url, group_name, enabled, verify_status, verify_ip, verify_latency_ms, ip_data, fail_count, blocked_until, verified_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (url) DO UPDATE SET
       group_name = EXCLUDED.group_name,
       enabled = EXCLUDED.enabled,
       verify_status = EXCLUDED.verify_status,
       verify_ip = EXCLUDED.verify_ip,
       verify_latency_ms = EXCLUDED.verify_latency_ms,
       ip_data = EXCLUDED.ip_data,
       fail_count = EXCLUDED.fail_count,
       blocked_until = EXCLUDED.blocked_until,
       verified_at = EXCLUDED.verified_at`,
    [
      p.url, p.groupName, p.enabled, p.verifyStatus, p.verifyIp, 
      p.verifyLatencyMs, p.ipData ? JSON.stringify(p.ipData) : null,
      p.failCount, p.blockedUntil, p.verifiedAt
    ]
  );
}

export async function dbDeleteProxy(url) {
  await pool.query(`DELETE FROM proxies WHERE url = $1`, [url]);
}

export async function dbClearAllProxies() {
  await pool.query(`DELETE FROM proxies`);
}
