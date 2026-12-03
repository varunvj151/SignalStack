# SignalStack — External Cron Scheduler Guide (Free-Tier Architecture)

> [!IMPORTANT]
> Running automatic monitoring on ₹0 free tiers treats **every 5 minutes (`*/5 * * * *`) as a scheduled target — not a guaranteed 5-minute SLA**. Free-tier hosting (such as Render Free Web Service) sleeps after ~15 minutes of HTTP inactivity, so waking the backend from sleep can take ~50–60 seconds and individual cycles can still be delayed or interrupted by cold starts, transient Worker errors, or Atlas M0 limits.

---

## 1. Architecture Overview

In local development, Docker Compose, and Minikube, SignalStack runs an in-process `setInterval` scheduler (`MONITOR_SCHEDULER_MODE=internal`). When deploying the backend on a free-tier platform that spins down idle web services, an in-process `setInterval` stops whenever the process sleeps.

In external trigger mode (`MONITOR_SCHEDULER_MODE=external`), a free-tier **Cloudflare Workers Cron Trigger** sends an authenticated request every 5 minutes, waking the Render Free backend when asleep and running a single shared monitoring cycle:

```text
Cloudflare Workers Cron (*/5 * * * * UTC)
   │  POST /api/internal/monitor-cycle
   │  Headers: X-Monitor-Secret + X-Monitor-Execution-Id
   ▼
Render Free Backend (MONITOR_SCHEDULER_MODE=external)
   ├─ 1. Verify X-Monitor-Secret with SHA-256 timingSafeEqual
   ├─ 2. Verify MongoDB readyState === 1 & executionId format
   ├─ 3. Acquire atomic SchedulerLock lease (global-monitoring-cycle)
   ├─ 4. Return HTTP 202 Accepted quickly & execute existing cycle:
   │       Project.find -> SSRF-safe checkWebsiteHealth -> MonitorCheck.create
   │       -> Incident open/update/resolve -> Socket.IO room emissions
   └─ 5. Release SchedulerLock lease & record lastExecutionId
```

---

## 2. Scheduler Modes (`internal` vs `external`)

SignalStack resolves scheduler behavior cleanly via [monitoringScheduler.js](file:///c:/Users/varun/OneDrive/Documents/flutter1/SignalStack/backend/src/services/monitoringScheduler.js):

| Configuration | Mode | Behavior | Recommended Environment |
| :--- | :--- | :--- | :--- |
| Default (unset) or `MONITOR_SCHEDULER_MODE=internal` | `internal` | Starts `setInterval` inside Node process | Local dev, Docker Compose, Kubernetes |
| `MONITOR_SCHEDULER_MODE=external` or `ENABLE_INTERNAL_SCHEDULER=false` | `external` | Does **not** start `setInterval`; monitoring runs on `POST /api/internal/monitor-cycle` (and manual checks still work) | Free-tier cloud (Render Free + Cloudflare Workers Cron) |

Notice there is **one** monitoring/incident pipeline (`executeCycleBody` -> `monitoringService` -> `MonitorCheck` -> `incidentService` -> `realtimeService`). External scheduling only swaps **what triggers** the cycle.

---

## 3. Overlap, Duplicate & Restart Coordination (`SchedulerLock`)

Because external triggers can overlap with slow checks, retries, or container restarts, SignalStack protects cycles at three layers:

1. **In-memory lock guard:** `triggerCycle()` checks `isAcquiringLock || activeCyclePromise !== null` and rejects concurrent in-process triggers immediately with **HTTP `409 Conflict`** (`status: "cycle_in_progress"`).
2. **MongoDB atomic lease, periodic renewal & ACID transactional fencing (`SchedulerLock`):** Before starting checks, `acquireLock()` atomically claims an existing unlocked/expired [SchedulerLock.js](file:///c:/Users/varun/OneDrive/Documents/flutter1/SignalStack/backend/src/models/SchedulerLock.js) document without `upsert: true` (using `create()` only when the singleton lock document does not yet exist, with `$inc: { leaseGeneration: 1 }`).
   - While checks run, a heartbeat timer renews `lockedUntil` periodically (`leaseDurationMs / 3` = `80s` by default for a `240s` lease) strictly scoped by `{ lockKey, holderId, leaseGeneration }`, and clears cleanly in `finally`.
   - External production mode fails closed (`HTTP 503` / startup abort) if MongoDB is disconnected, required unique indexes are unverified, or replica-set transactions are unsupported — never falling back to a local lock.
   - All network probes run outside database locks; persistence executes sequentially per process inside a multi-document ACID transaction that atomically performs a conditional write (`$inc: { writeSequence: 1 }`) against `{ lockKey, holderId, leaseGeneration, lockedUntil: { $gt: now } }`, inserts the [MonitorCheck.js](file:///c:/Users/varun/OneDrive/Documents/flutter1/SignalStack/backend/src/models/MonitorCheck.js) record (`{ project, executionId }` unique partial index `{ executionId: { $type: 'string' } }`), and applies the matching [Incident.js](file:///c:/Users/varun/OneDrive/Documents/flutter1/SignalStack/backend/src/models/Incident.js) transition atomically. Socket.IO events emit strictly after transaction commit.
   - If a backend crashes or restarts mid-cycle (`SIGKILL`), the stale lease expires after `240000` ms (`4` minutes), allowing the next trigger to recover while already-persisted `(project, executionId)` checks are reused without duplicating rows or double-incrementing `Incident.failureCount`.
3. **Atomic completion tracking, durable `MonitorCycleRun` & bounded `executionId` deduplication:** Durable run state (`running`, `completed`, `partial_failure`, `aborted`, `failed`) is stored in [MonitorCycleRun.js](file:///c:/Users/varun/OneDrive/Documents/flutter1/SignalStack/backend/src/models/MonitorCycleRun.js) (bounded 7-day operational TTL; historical `MonitorCheck`/`Incident`/`Deployment` data untouched) and inspectable via `GET /api/internal/monitor-cycles/:executionId`. Only cycles with zero internal persistence failures and zero skipped/aborted targets record `lastExecutionId` and append to the bounded `recentExecutionIds` array (last `24` completed cycles, covering ~2 hours at 5-minute intervals). Stopped cycles or partial DB write failures never mark the execution ID completed, allowing safe retries while atomic `lastExecutionId: { $ne }` / `recentExecutionIds: { $nin }` claim filters return **HTTP `200 OK`** (`status: "duplicate"`) on replays within the retention window.

---

## 4. Security Controls

- **Separate secret:** `MONITOR_TRIGGER_SECRET` MUST be generated independently from `JWT_SECRET` and `WEBHOOK_SECRET`. Never commit it or expose it to frontend `VITE_*` variables.
- **Timing-safe comparison:** [internalController.js](file:///c:/Users/varun/OneDrive/Documents/flutter1/SignalStack/backend/src/controllers/internalController.js) hashes both secrets with SHA-256 and compares fixed-length digests via `crypto.timingSafeEqual`.
- **No user JWT access:** Ordinary authenticated users (`Authorization: Bearer <token>`) receive **HTTP `401 Unauthorized`** on `POST /api/internal/monitor-cycle`.
- **Fail-closed unconfigured behavior:** If `MONITOR_TRIGGER_SECRET` is missing/blank or MongoDB is disconnected, the endpoint responds **HTTP `503 Service Unavailable`**.
- **Rate limiting:** `internalTriggerRateLimiter` bounds unexpected trigger floods (default `30` requests / `60s`, configurable via `INTERNAL_TRIGGER_RATE_LIMIT_*`).
- **Locked Worker HTTP entrypoint:** [infrastructure/cloudflare-monitor/src/index.js](file:///c:/Users/varun/OneDrive/Documents/flutter1/SignalStack/infrastructure/cloudflare-monitor/src/index.js) returns **HTTP `404`** from `fetch()`, so nobody on the public internet can trigger monitoring via the Worker URL.

---

## 5. Free-Tier Setup Instructions (₹0)

### Step 1: Generate a dedicated `MONITOR_TRIGGER_SECRET`

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Keep this generated value strictly in your Render Dashboard environment variables and Cloudflare Worker Secrets.

### Step 2: Configure the Render Free Backend Service

Set the following environment variables on your Render Web Service:

| Variable | Value |
| :--- | :--- |
| `NODE_ENV` | `production` |
| `MONGODB_URI` | Your MongoDB Atlas M0 `mongodb+srv://...` connection string |
| `JWT_SECRET` | Random 64-char hex secret (separate) |
| `WEBHOOK_SECRET` | Random 64-char hex secret (separate) |
| `MONITOR_SCHEDULER_MODE` | `external` |
| `MONITOR_TRIGGER_SECRET` | The random 64-char hex secret generated in Step 1 |
| `CORS_ORIGIN` | Your exact deployed frontend HTTPS URL (e.g. `https://signalstack.onrender.com`) |
| `TRUST_PROXY` | `1` |

### Step 3: Deploy the Cloudflare Workers Cron Trigger

Free Cloudflare Workers plans include **100,000 requests/day** and **`10 ms` CPU time per invocation** (outbound `fetch()` I/O waiting inside `ctx.waitUntil()` does not count against CPU time).

From `infrastructure/cloudflare-monitor`:

```powershell
# 1. Run local tests without needing a Cloudflare login
npm test

# 2. Authenticate Wrangler CLI with your free Cloudflare account (no paid plan required)
npx wrangler login

# 3. Upload encrypted secrets (never commit BACKEND_URL if private, or MONITOR_TRIGGER_SECRET)
npx wrangler secret put MONITOR_TRIGGER_SECRET
npx wrangler secret put BACKEND_URL
# When prompted for BACKEND_URL, enter e.g. https://your-signalstack-backend.onrender.com

# 4. Deploy the */5 * * * * cron worker
npx wrangler deploy
```

> [!NOTE]
> If your backend already runs publicly and you want `BACKEND_URL` visible in Wrangler configuration, you may alternatively set `[vars] BACKEND_URL = "https://your-signalstack-backend.onrender.com"` in [wrangler.toml](file:///c:/Users/varun/OneDrive/Documents/flutter1/SignalStack/infrastructure/cloudflare-monitor/wrangler.toml), while keeping `MONITOR_TRIGGER_SECRET` exclusively via `wrangler secret put`.

### Step 4: Deploy Frontend to Cloudflare Pages Free

1. Connect `varunvj151/SignalStack` (`main`) in Cloudflare Pages (`₹0` Free plan: unlimited static bandwidth, 500 builds/month).
2. Configure build settings:
   - **Root directory:** `frontend`
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
3. Add **production build environment variables** (never `localhost`):
   - `VITE_API_BASE_URL` = `https://your-signalstack-backend.onrender.com`
   - `VITE_SOCKET_URL` = `https://your-signalstack-backend.onrender.com`
4. **SPA routing:** Vite does not emit a root `404.html`, so Cloudflare Pages automatically serves `/index.html` with `200 OK` on nested routes (`/dashboard`, `/projects/:id`). [vite.config.js](file:///c:/Users/varun/OneDrive/Documents/flutter1/SignalStack/frontend/vite.config.js) rejects `CF_PAGES=1` builds if `VITE_API_BASE_URL` or `VITE_SOCKET_URL` points to `localhost`.
5. Copy the resulting `https://<project>.pages.dev` URL into `CORS_ORIGIN` on Render Free (`NODE_ENV=production`).

### Step 5: Real MongoDB Replica-Set Integration Tests

Run `cd backend; npm run test:integration` locally (starts a local single-node WiredTiger replica set automatically via `mongodb-memory-server`, or set `MONGODB_INTEGRATION_URI` to test against Docker `mongo:8 --replSet rs0`).

---

## 6. Manual Verification Commands (PowerShell)

Test against a locally running backend (`MONITOR_SCHEDULER_MODE=external` and `MONITOR_TRIGGER_SECRET` configured in `backend/.env`):

```powershell
# Expect HTTP 401 when secret is missing or invalid
curl.exe -i -X POST http://localhost:5000/api/internal/monitor-cycle

# Expect HTTP 202 Accepted when valid X-Monitor-Secret is supplied
curl.exe -i -X POST http://localhost:5000/api/internal/monitor-cycle `
  -H "X-Monitor-Secret: REPLACE_WITH_LOCAL_SECRET" `
  -H "X-Monitor-Execution-Id: manual-smoke-1"

# Replaying the same completed executionId after cycle finishes returns HTTP 200 (duplicate: true)
curl.exe -i -X POST http://localhost:5000/api/internal/monitor-cycle `
  -H "X-Monitor-Secret: REPLACE_WITH_LOCAL_SECRET" `
  -H "X-Monitor-Execution-Id: manual-smoke-1"
```

Expected response codes:
- `202 Accepted`: monitoring cycle started asynchronously.
- `409 Conflict`: a cycle is already running (`cycle_in_progress`).
- `200 OK`: execution ID already completed (`duplicate`).
- `401 Unauthorized`: invalid/missing `X-Monitor-Secret` (including regular user JWTs).
- `503 Service Unavailable`: secret unconfigured, DB disconnected, or backend shutting down.

---

## 7. Failure Handling & Free-Tier Limitations

- **Render Free cold starts & bounded Worker retries:** The Worker uses `REQUEST_TIMEOUT_MS=55000` and up to `MAX_RETRY_ATTEMPTS=2` retries with exponential backoff (`RETRY_DELAY_MS=2000`) on transient `502`/`503`/`504`, timeout (`AbortError`), and network errors, reusing the exact same `executionId`. Authentication failures (`401`) are never retried. Note that Render cold starts or sustained platform outages exceeding retries still fail cleanly, and `scheduled()` rejects inside `ctx.waitUntil()` so Cloudflare Cron telemetry marks failed or `409`-skipped invocations as errored rather than silently succeeding.
- **`202 Accepted` vs completed cycle semantics:** `202 Accepted` confirms the backend accepted the request and started `executeCycleBody` asynchronously, NOT that every website check completed. If the backend crashes mid-cycle after returning `202`, remaining targets wait until lease expiry/next trigger; `200 duplicate` means that `executionId` completed cleanly in an earlier run.
- **Process crash or restart mid-cycle:** On graceful `SIGTERM`, `stopMonitoringScheduler()` waits for active checks to drain. On sudden kill/sleep, in-flight checks stop and `SchedulerLock.lockedUntil` expires after 4 minutes (`240000ms`), allowing recovery without manual database cleanup.
- **Single-instance Socket.IO rooms:** Connected browser dashboards receive live `monitor:check-completed`, `incident:opened`, and `incident:resolved` events during external cron cycles as long as the client is connected to that single Render Free backend instance.
- **Storage & retention unchanged:** Historical `MonitorCheck`, `Incident`, and `Deployment` records remain preserved under existing schemas with no deletion or TTL mutation; monitor your MongoDB Atlas M0 512 MB free storage quota over time.
