<div align="center">

# SignalStack

**Real-time full-stack uptime monitoring, automated incident tracking, and deployment observability platform.**

[![SignalStack CI](https://github.com/varunvj151/SignalStack/actions/workflows/ci.yml/badge.svg)](https://github.com/varunvj151/SignalStack/actions/workflows/ci.yml)
[![Live App](https://img.shields.io/badge/Live_Demo-Cloudflare_Pages-F38020?logo=cloudflarepages&logoColor=white)](https://signalstack-e2h.pages.dev)
[![Node.js](https://img.shields.io/badge/Node.js-24-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)](https://expressjs.com/)
[![MongoDB](https://img.shields.io/badge/MongoDB-8_Replica_Set-47A248?logo=mongodb&logoColor=white)](https://www.mongodb.com/)
[![Socket.IO](https://img.shields.io/badge/Socket.IO-4.8-010101?logo=socketdotio&logoColor=white)](https://socket.io/)
[![License: ISC](https://img.shields.io/badge/License-ISC-blue.svg)](LICENSE)

[**Live Application**](https://signalstack-e2h.pages.dev) · [**API Health Check**](https://signalstack-backend-sr0z.onrender.com/api/health) · [**Architecture Guide**](docs/ARCHITECTURE.md) · [**External Cron & Transactions**](docs/EXTERNAL_SCHEDULER.md)

</div>

---

> [!NOTE]
> **Live Free-Tier Hosting:** The public deployment runs at **₹0 cost** on **Cloudflare Pages** (React SPA), **Render Free** (Express + Socket.IO API), **Cloudflare Workers Cron** (`*/5 * * * *` scheduler trigger), and **MongoDB Atlas M0** (3-node replica set). On Render Free, idle instances spin down after ~15 minutes of inactivity, so the first request after sleep can take ~50–60 seconds to wake.

---

## Table of Contents

- [Engineering Highlights](#engineering-highlights)
- [System Architecture](#system-architecture)
- [Feature Matrix](#feature-matrix)
- [Technology Stack](#technology-stack)
- [API & Real-Time Events Reference](#api--real-time-events-reference)
- [Deployment Topologies](#deployment-topologies)
- [Local Development Setup](#local-development-setup)
- [Environment Configuration](#environment-configuration)
- [Testing & CI Pipeline](#testing--ci-pipeline)
- [Project Structure](#project-structure)
- [Documentation Index](#documentation-index)
- [Known Trade-Offs & Limitations](#known-trade-offs--limitations)
- [License](#license)

---

## Engineering Highlights

SignalStack goes beyond basic CRUD + `setInterval` polling to handle real distributed and security failure modes cleanly:

- **SSRF-Hardened Target Probing (`backend/src/utils/ssrfGuard.js`):** Validates schemes (`http:`/`https:` only), blocks `.localhost`/`.local`/`.internal` hostnames, inspects DNS-resolved IPv4/IPv6 addresses with `ipaddr.js` (including unwrapping IPv4-mapped IPv6 like `::ffff:127.0.0.1`) to block loopback, private, link-local, CGNAT, and cloud-metadata ranges, pins the TCP socket to the validated IP to defeat DNS rebinding, disables redirects, and discards response bodies safely.
- **Transactional Lease Fencing & Execution Idempotency (`monitoringScheduler.js`):** Supports both in-process `setInterval` (`internal`) and serverless cron triggering (`external`). External runs acquire an atomic `SchedulerLock` (`holderId` + monotonic `leaseGeneration`) with periodic lease renewal and fail-closed enforcement in production. Each check persists inside a multi-document MongoDB ACID transaction alongside a conditional lock fence (`$inc: { writeSequence: 1 }`) and atomic `Incident` updates, backed by a partial unique compound index `{ project: 1, executionId: 1 }` and durable `MonitorCycleRun` telemetry so stale workers cannot corrupt state and retried partial cycles never duplicate checks or `failureCount`.
- **HMAC-SHA256 Deployment Webhooks (`POST /api/webhooks/deployments`):** Captures unmodified raw JSON request bytes (`64 KiB` limit) *before* Express JSON parsing, verifies `sha256=<hex>` digests over `<timestamp>.<rawBody>` using SHA-256/`crypto.timingSafeEqual`, enforces replay windows (`WEBHOOK_TOLERANCE_SECONDS`), and tracks deployment states idempotently per `(project, provider, deploymentId)`.
- **Scoped Real-Time Push (`realtimeService.js` + `config/socket.js`):** Socket.IO authenticates connections during the handshake using HS256 JWT `sub` verification, binds clients strictly to private `user:<ownerId>` rooms, and emits sanitized telemetry strictly *after* database commits—with automatic REST resync on reconnect.
- **Defense-in-Depth HTTP Security:** Disables `x-powered-by`, applies Helmet headers (`crossOriginResourcePolicy: cross-origin`), enforces explicit allowlisted CORS origins (never `*` with credentials), applies dedicated rate limiters (`express-rate-limit`) on auth, manual checks, webhooks, and internal cron triggers, and centralizes JSON error sanitization without leaking stack traces.

---

## System Architecture

```mermaid
flowchart TB
    Browser["Browser Client<br/>React 19 · Vite · Tailwind CSS"]
    Pages["Cloudflare Pages Free<br/>Static SPA CDN"]
    Cron["Cloudflare Workers Cron<br/>*/5 * * * * · Bounded Retries"]
    CICD["CI/CD & Webhooks<br/>HMAC-SHA256 Signed"]
    API["Node.js 24 + Express 5 + Socket.IO<br/>Render Free · Docker · Kubernetes"]
    Atlas[("MongoDB 8 Replica Set<br/>Users · Projects · MonitorChecks<br/>Incidents · Deployments<br/>SchedulerLocks · MonitorCycleRuns")]
    Targets["Public HTTP / HTTPS Targets<br/>DNS Pinned · SSRF Protected"]

    Browser -->|HTTPS SPA Assets| Pages
    Browser <-->|"REST API + JWT WebSocket"| API
    Cron -->|"POST /api/internal/monitor-cycle<br/>X-Monitor-Secret + executionId"| API
    CICD -->|"POST /api/webhooks/deployments<br/>X-SignalStack-Signature"| API
    API <-->|"ACID Transactions & Indexes"| Atlas
    API -->|"SSRF-Guarded Probes"| Targets
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for sequence diagrams, database collections, and request lifecycles.

---

## Feature Matrix

| Area | Implemented Capabilities |
|---|---|
| **Authentication & Isolation** | Registration & login (`bcryptjs` + HS256 JWT), `ProtectedRoute` UI guards, strict DB `owner` scoping across all API and Socket.IO queries |
| **Project Monitoring** | Project create/edit/delete, SSRF-safe manual **Check Now** button with per-project request locking, rolling `24h` / `7d` / `30d` uptime & latency stats |
| **Incident Detection** | Automatic open on first failure, failure-counter updates, automatic resolution (`resolvedAt`, `durationMs`) on recovery, partial unique open-incident protection |
| **External Cron & Resiliency** | Cloudflare Worker (`*/5 * * * *`), idempotent `executionId` tracking, bounded retries on `502`/`503`/`504`/timeouts, distributed `SchedulerLock` leasing, ACID transactions |
| **Deployment Tracking** | Signed generic deployment webhooks (`queued`, `in_progress`, `succeeded`, `failed`, `canceled`), deduplicated retries, UI deployment timeline & latest badge |
| **Real-Time Telemetry** | Live `monitor:check-completed`, `incident:opened`, `incident:resolved`, and `deployment:updated` updates over authenticated Socket.IO rooms |
| **Infrastructure & CI** | Production multi-stage Dockerfiles, Compose replica set (`mongo:8 --replSet rs0`), Minikube Kubernetes Kustomize bundle, `render.yaml` Blueprint, 6-job GitHub Actions CI |

---

## Technology Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, Vite 8, Tailwind CSS 4, React Router 7, Axios, Socket.IO Client 4.8 |
| **Backend** | Node.js 24, Express 5, Mongoose 9, Socket.IO 4.8, `bcryptjs`, `jsonwebtoken`, `helmet`, `express-rate-limit`, `ipaddr.js` |
| **Database** | MongoDB 8 (3-node Replica Set on Atlas `M0`, `--replSet rs0` in Compose/CI, `StatefulSet` in K8s) |
| **Serverless & Hosting** | Cloudflare Pages Free, Cloudflare Workers Cron, Render Free (`render.yaml`) |
| **Containers & Orchestration** | Docker multi-stage builds, Nginx `1.27-alpine`, Docker Compose, Kubernetes + Minikube |
| **Testing & Quality** | Jest 30 + Supertest + `mongodb-memory-server` (real WiredTiger replica set), Vitest 5 + Testing Library, `node --test`, GitHub Actions |

---

## API & Real-Time Events Reference

### REST Endpoints

| Method & Path | Auth | Rate Limit *(default)* | Purpose |
|---|---|---|---|
| `GET /api/health` | Public | — | Liveness/readiness health status & timestamp |
| `POST /api/auth/register` | Public | 25 / 15m | Create account and issue HS256 JWT |
| `POST /api/auth/login` | Public | 25 / 15m | Authenticate user credentials and issue JWT |
| `POST /api/projects` | Bearer JWT | — | Create monitored website project |
| `GET /api/projects` | Bearer JWT | — | List projects owned by authenticated user |
| `GET /api/projects/:id` | Bearer JWT | — | Get single owned project details |
| `PUT /api/projects/:id` | Bearer JWT | — | Update owned project configuration |
| `DELETE /api/projects/:id` | Bearer JWT | — | Delete owned project |
| `POST /api/projects/:id/check` | Bearer JWT | 60 / 60s | Trigger immediate SSRF-guarded health probe |
| `GET /api/projects/:id/checks` | Bearer JWT | — | Paginated historical `MonitorCheck` log |
| `GET /api/projects/:id/stats` | Bearer JWT | — | Rolling `24h`, `7d`, and `30d` uptime & latency stats |
| `GET /api/projects/:id/incidents` | Bearer JWT | — | Outage history (`open` & `resolved`) |
| `GET /api/projects/:id/deployments` | Bearer JWT | — | Paginated deployment timeline (`status`, `environment` filters) |
| `GET /api/projects/:id/deployments/:deploymentId` | Bearer JWT | — | Single deployment lookup by Mongo `_id` or provider `deploymentId` |
| `POST /api/webhooks/deployments` | HMAC-SHA256 | 120 / 60s | Ingest signed deployment webhook (`generic` adapter) |
| `POST /api/webhooks/deployments/:provider` | HMAC-SHA256 | 120 / 60s | Provider-scoped webhook ingestion (`generic`) |
| `POST /api/internal/monitor-cycle` | `X-Monitor-Secret` | 30 / 60s | Trigger idempotent monitoring cycle (`202`, `200`, `409`, `503`) |
| `GET /api/internal/monitor-cycles/:executionId` | `X-Monitor-Secret` | 30 / 60s | Query durable `MonitorCycleRun` status |

### Socket.IO Events (`user:<ownerId>` Private Rooms)

Connections authenticate via `{ auth: { token } }` and emit sanitized payloads strictly after database commits ([realtimeService.js](backend/src/services/realtimeService.js)):

- `monitor:check-completed` — `{ projectId, status, statusCode, responseTimeMs, isReachable, errorType, checkedAt }`
- `incident:opened` — `{ incidentId, projectId, startedAt, status, failureCount, lastErrorType }`
- `incident:resolved` — `{ incidentId, projectId, startedAt, resolvedAt, durationMs, status, failureCount }`
- `deployment:updated` — `{ id, projectId, provider, deploymentId, environment, status, deploymentUrl, commitSha, startedAt, completedAt, failureMessage, eventReceivedAt }`

---

## Deployment Topologies

### 1. Free-Tier Cloud Production (₹0 Architecture)

| Component | Service | Configuration |
|---|---|---|
| **Frontend** | Cloudflare Pages Free | Static Vite SPA build (`CF_PAGES=1` enforces non-localhost `VITE_*` URLs) |
| **Backend** | Render Free (`render.yaml`) | Node web service (`MONITOR_SCHEDULER_MODE=external`, `TRUST_PROXY=1`) |
| **Cron Trigger** | Cloudflare Workers Free | `infrastructure/cloudflare-monitor` runs every `*/5 * * * *` via `ctx.waitUntil` |
| **Database** | MongoDB Atlas `M0` Free | 3-node replica set enabling full multi-document ACID transactions |

Full step-by-step setup and failure-mode documentation live in [docs/EXTERNAL_SCHEDULER.md](docs/EXTERNAL_SCHEDULER.md) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

### 2. Docker Compose (Local Multi-Container Stack)

`docker-compose.yml` orchestrates `mongo:8 --replSet rs0`, `backend`, and Nginx `frontend` with health-checked dependency ordering (`condition: service_healthy`) and persistent named volume storage (`mongo_data`):

```bash
cp .env.example .env
# Generate a local JWT secret and set JWT_SECRET= and WEBHOOK_SECRET= in .env
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

docker compose up -d --build
```

- Frontend SPA: `http://localhost:5173`
- Backend REST & Socket.IO: `http://localhost:5000`
- Useful lifecycle commands: `docker compose ps`, `docker compose logs -f backend`, `docker compose down` (preserves data) or `docker compose down -v` (resets database volume).

### 3. Kubernetes with Minikube

Declarative manifests under `infrastructure/kubernetes/` deploy:
- `signalstack-mongo` `StatefulSet` (`mongo:8`, `1Gi` `ReadWriteOnce` PVC, headless Service)
- `signalstack-backend` `Deployment` (`replicas: 1`, `ClusterIP: 5000`, `/api/health` startup/readiness/liveness probes)
- `signalstack-frontend` `Deployment` (`replicas: 2`, Nginx reverse proxy for `/api/` & WebSockets, `NodePort: 30173`)

```powershell
minikube start --driver=docker --cpus=2 --memory=2560mb
.\infrastructure\kubernetes\scripts\build-images.ps1
kubectl apply -f infrastructure/kubernetes/namespace.yaml
$jwt = node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
kubectl create secret generic signalstack-secret -n signalstack --from-literal=JWT_SECRET=$jwt
.\infrastructure\kubernetes\scripts\deploy.ps1
kubectl port-forward -n signalstack svc/signalstack-frontend 5173:80
```

See [docs/KUBERNETES.md](docs/KUBERNETES.md) for architecture walkthroughs, rolling updates, rollbacks, and troubleshooting.

---

## Local Development Setup

### Prerequisites
- Node.js `24+` and npm
- MongoDB Atlas connection string (or local Docker / MongoDB 8 instance)

### 1. Backend API & Scheduler (`http://localhost:5000`)

```bash
cd backend
npm install
cp .env.example .env   # Configure MONGODB_URI, JWT_SECRET, WEBHOOK_SECRET, CORS_ORIGIN
npm run dev
```

### 2. Frontend Vite Client (`http://localhost:5173`)

```bash
cd frontend
npm install
cp .env.example .env   # Ensure VITE_API_BASE_URL=http://localhost:5000
npm run dev
```

---

## Environment Configuration

Never commit `.env`, `.dev.vars`, or Kubernetes `Secret` manifests containing real credentials. Generate dedicated 32-byte random keys for each secret purpose (`JWT_SECRET`, `WEBHOOK_SECRET`, `MONITOR_TRIGGER_SECRET`):

```bash
node -e "const c=require('crypto'); for (const k of ['JWT_SECRET','WEBHOOK_SECRET','MONITOR_TRIGGER_SECRET']) console.log(k + '=' + c.randomBytes(32).toString('hex'))"
```

<details>
<summary><strong>Backend Environment Variables (<code>backend/.env.example</code>)</strong></summary>

| Variable | Description | Example / Default |
|---|---|---|
| `MONGODB_URI` | MongoDB / Atlas connection string (`replicaSet` for transactions) | `mongodb+srv://...` |
| `PORT` | Express + Socket.IO server listen port | `5000` |
| `JWT_SECRET` | Dedicated signing key for HS256 auth tokens | *(32+ random bytes)* |
| `JWT_EXPIRES_IN` | Token expiration window | `1h` |
| `CORS_ORIGIN` | Allowed frontend origin(s), comma-separated (never `*`) | `http://localhost:5173` |
| `MONITOR_SCHEDULER_MODE` | `internal` (`setInterval`) or `external` (cron endpoint) | `internal` |
| `MONITOR_TRIGGER_SECRET` | Dedicated secret for `POST /api/internal/monitor-cycle` | *(32+ random bytes)* |
| `MONITOR_INTERVAL_MS` | Internal polling interval in milliseconds | `300000` |
| `MONITOR_CONCURRENCY` | Max parallel target probes per cycle (`1`–`20`) | `5` |
| `MONITOR_TIMEOUT_MS` | HTTP probe timeout per website in milliseconds | `10000` |
| `WEBHOOK_SECRET` | Dedicated HMAC-SHA256 key for deployment webhooks | *(32+ random bytes)* |
| `WEBHOOK_TOLERANCE_SECONDS` | Max timestamp skew accepted on webhooks | `300` |
| `TRUST_PROXY` | Set to `1` behind a single trusted LB / Nginx / Render proxy | *(empty / `1`)* |

</details>

<details>
<summary><strong>Frontend & Cloudflare Worker Environment Variables</strong></summary>

**Frontend (`frontend/.env.example`)** — Build-time values embedded into static assets (never place secrets in `VITE_*`):

| Variable | Description | Local / Cloud Example |
|---|---|---|
| `VITE_API_BASE_URL` | Backend Express origin (or `/` when Nginx reverse-proxied) | `http://localhost:5000` |
| `VITE_SOCKET_URL` | Optional Socket.IO origin (defaults to `VITE_API_BASE_URL`) | `http://localhost:5000` |

**Cloudflare Cron Worker (`infrastructure/cloudflare-monitor/wrangler.toml`)**:

| Variable | Kind | Purpose |
|---|---|---|
| `BACKEND_URL` | Var / Secret | Public HTTPS backend origin without trailing slash |
| `MONITOR_TRIGGER_SECRET` | Encrypted Secret | Matches Render backend `MONITOR_TRIGGER_SECRET` (`wrangler secret put`) |
| `REQUEST_TIMEOUT_MS` | Plain Var | Outbound request abort timeout (`55000` ms) |
| `MAX_RETRY_ATTEMPTS` | Plain Var | Bounded retries beyond initial attempt (`2`) |
| `RETRY_DELAY_MS` | Plain Var | Base exponential backoff delay (`2000` ms) |

</details>

---

## Testing & CI Pipeline

Every push and pull request targeting `main` runs 6 automated checks in [ci.yml](.github/workflows/ci.yml):
`backend-test` · `backend-integration-test` *(live `mongo:8 --replSet rs0`)* · `frontend-test` *(Vitest + Vite build)* · `cloudflare-worker-test` · `docker-build` · `kubernetes-validate` (`kubectl kustomize`).

```bash
# Backend unit & API suites (Jest + Supertest)
cd backend && npm test -- --no-coverage

# Backend real WiredTiger MongoDB replica-set integration suite
cd backend && npm run test:integration -- --no-coverage

# Frontend component, context & client suites + production build
cd frontend && npm test && npm run build

# Cloudflare Workers Cron unit & retry-semantics suite
cd infrastructure/cloudflare-monitor && npm test

# Render Kubernetes Kustomize bundle cleanly
kubectl kustomize infrastructure/kubernetes > /dev/null
```

---

## Project Structure

```text
SignalStack/
├── .github/
│   ├── PULL_REQUEST_TEMPLATE.md
│   └── workflows/ci.yml                # 6-job GitHub Actions CI pipeline
├── backend/
│   ├── src/
│   │   ├── config/                     # database.js, cors.js, socket.js, deploymentConstants.js
│   │   ├── controllers/                # authController, projectController, webhookController, internalController
│   │   ├── middleware/                 # authMiddleware.js, rateLimitMiddleware.js
│   │   ├── models/                     # User, Project, MonitorCheck, Incident, Deployment, SchedulerLock, MonitorCycleRun
│   │   ├── routes/                     # authRoutes, projectRoutes, webhookRoutes, internalRoutes
│   │   ├── services/                   # monitoringService, monitoringScheduler, statsService, incidentService,
│   │   │                               # deploymentService, realtimeService, webhookAdapters/
│   │   ├── utils/                      # ssrfGuard.js, urlValidator.js
│   │   └── __tests__/                  # Jest unit/API tests + integration/ WiredTiger replica-set suite
│   ├── Dockerfile
│   └── .env.example
├── frontend/
│   ├── src/
│   │   ├── components/                 # Navbar, ProtectedRoute, ProjectCard, ProjectForm, StatsCards,
│   │   │                               # CheckHistory, IncidentList, DeploymentList, StatusBadge, ConfirmDialog, etc.
│   │   ├── context/                    # AuthContext, SocketContext
│   │   ├── pages/                      # LoginPage, RegisterPage, DashboardPage, ProjectDetailPage
│   │   ├── services/                   # apiClient, authService, projectService, socketClient
│   │   └── utils/                      # formatters, tokenStorage, validation
│   ├── Dockerfile                      # Multi-stage Vite build + nginx:1.27-alpine runtime
│   ├── nginx.conf
│   ├── vite.config.js                  # Includes CF_PAGES production VITE_* safety guard
│   └── .env.example
├── infrastructure/
│   ├── cloudflare-monitor/             # Cloudflare Workers Cron (*/5 * * * *) + Wrangler config + node:test suite
│   └── kubernetes/                     # Namespace, ConfigMap, MongoDB StatefulSet, Deployments, Services, scripts/
├── docs/                               # ARCHITECTURE, EXTERNAL_SCHEDULER, WEBHOOKS, KUBERNETES, DEPLOYMENT guides
├── docker-compose.yml                  # mongo:8 (--replSet rs0) + backend + frontend
├── render.yaml                         # Render Free Web Service Blueprint
├── .env.example                        # Root Docker Compose template
├── LEARNING_PROGRESS.md                # Incremental build & engineering log
└── LICENSE                             # ISC License
```

---

## Documentation Index

| Document | Focus |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System boundaries, request/Socket.IO data flow, collections, and topologies |
| [docs/EXTERNAL_SCHEDULER.md](docs/EXTERNAL_SCHEDULER.md) | Cloudflare Workers Cron setup, `SchedulerLock` lease fencing, ACID transactions & idempotency |
| [docs/WEBHOOKS.md](docs/WEBHOOKS.md) | `POST /api/webhooks/deployments` HMAC-SHA256 signing spec, replay checks & PowerShell test snippet |
| [docs/KUBERNETES.md](docs/KUBERNETES.md) | Docker vs Compose vs K8s concepts, StatefulSets, probes & Minikube deployment guide |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Production security checklist, TLS/CORS setup, backups, updates & fast rollbacks |
| [LEARNING_PROGRESS.md](LEARNING_PROGRESS.md) | End-to-end engineering milestone log across all build phases |

---

## Known Trade-Offs & Limitations

- **Client JWT storage (`localStorage`):** Keeping JWTs in `localStorage` simplifies cross-origin SPA hosting (`pages.dev` -> `onrender.com`) on free tiers, with XSS trade-offs compared to `HttpOnly; Secure; SameSite` cookies + CSRF tokens.
- **Check-based uptime metric:** `uptimePercentage` computes `successfulChecks / totalChecks` inside `24h` / `7d` / `30d` windows rather than time-weighted SLA interpolation.
- **Single-instance Socket.IO rooms:** Connected browsers receive live broadcasts from the active backend replica (add `@socket.io/redis-adapter` if scaling HTTP/WS pods beyond `replicas: 1`).
- **Free-tier cold starts:** Render Free sleeps idle web services after ~15 minutes of inactivity; the Cloudflare Worker mitigates transient startup delays with a `55000ms` timeout and up to `2` bounded retries carrying the same `executionId`.

---

## License

Licensed under the [ISC License](LICENSE).
