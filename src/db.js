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
  `);

  -- Migration: Add group_name separately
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

export async function deleteJobs(status = null) {
  if (status) {
    await pool.query(`DELETE FROM jobs WHERE status = $1`, [status]);
  } else {
    await pool.query(`DELETE FROM jobs`);
  }
}
