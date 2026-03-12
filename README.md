# Parallel Web Action Framework

Reusable starter framework for running website actions in parallel on your own authorized websites.

## Included

- API service to queue jobs and fetch results
- Redis + BullMQ queue with retry policy
- Worker service with configurable concurrency
- Playwright browser pool with fresh context per job
- Proxy rotation manager with cooldown on repeated failures
- Dashboard UI for creating jobs and monitoring status
- PostgreSQL persistence for job history and results

## Architecture

- `src/api.js`: REST API + static dashboard hosting
- `src/worker.js`: Job execution pipeline
- `src/browserPool.js`: Browser process pooling
- `src/proxyManager.js`: Round-robin proxy selection with health checks
- `src/automation.js`: Default login/action routine to customize
- `src/db.js`: Job persistence layer

## Quick Start (Docker)

1. Copy env template:

```bash
cp .env.example .env
```

2. Start API + dependencies:

```bash
docker compose up -d postgres redis api
```

3. Start workers (example: 6 worker containers):

```bash
docker compose up -d --scale worker=6 worker
```

4. Open dashboard:

- `http://localhost:4000`

## Quick Start (Local)

1. Install dependencies:

```bash
npm install
```

2. Start local Postgres and Redis (or adjust `.env` to your own services)

3. Run API and worker:

```bash
npm run dev
```

## API

- `POST /api/jobs`
- `GET /api/jobs?limit=30`
- `GET /api/jobs/:id`
- `GET /health`

### `POST /api/jobs` body

```json
{
  "targetUrl": "https://your-site.com/login",
  "username": "user1",
  "password": "secret",
  "selectors": {
    "username": "#email",
    "password": "#password",
    "submit": "button[type='submit']"
  },
  "postLoginWaitMs": 2000
}
```

## Key Config

- `WORKER_CONCURRENCY`: Parallel jobs per worker container
- `BROWSER_POOL_SIZE`: Browsers per worker container
- `HEADLESS`: `true` for production scale
- `JOB_ATTEMPTS`: Max attempts per job
- `JOB_BACKOFF_MS`: Base retry delay for exponential backoff
- `PROXY_LIST`: Comma-separated proxy URLs
- `PROXY_FAIL_THRESHOLD`: Failures before temporary block
- `PROXY_COOLDOWN_MS`: Time before proxy can be reused

Proxy format example:

```text
http://user:pass@host1:port,http://user:pass@host2:port
```

## Next Customization

- Replace `runWebsiteAction` in `src/automation.js` with your exact website flow
- Add richer result payloads (screenshots, logs, extracted data)
- Add auth/roles for dashboard users
- Add per-site or per-account rate limits
