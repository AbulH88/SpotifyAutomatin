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
  `);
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
        updated_at = NOW()
      WHERE id = $1
    `,
    [
      id,
      status,
      patch.attemptsMade ?? null,
      patch.result ? JSON.stringify(patch.result) : null,
      patch.error ?? null,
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
