# SignalStack — Learning Progress

This file tracks every lesson in the SignalStack learning journey.
Each lesson is a small, focused unit that builds on the previous one.

---

## Legend

| Symbol | Meaning |
|---|---|
| 🟡 | In Progress |
| ✅ | Completed |
| 🔜 | Not Started |

---

## Phase 1 — Project Foundation

### Lesson 1 — Project Setup & Architecture Planning ✅
**Status:** Completed  
**Goal:** Set up the monorepo structure, understand the architecture, and plan the roadmap.

**What we do:**
- Inspect the workspace
- Create the folder structure (`frontend/`, `backend/`, `infrastructure/`, `docs/`)
- Write `README.md`, `LEARNING_PROGRESS.md`, `docs/ARCHITECTURE.md`
- Create a `.gitignore` appropriate for a MERN + Docker project

**Concepts to learn:**
- What is a monorepo and why we use it
- What each folder in the project is responsible for
- How HTTP requests flow from browser → frontend → backend → database
- What a `.gitignore` file does and why it matters
- The purpose of documentation in a real project

---

### Lesson 2 — Backend Initialization ✅
**Status:** Completed  
**Goal:** Set up the Express server and connect it to MongoDB.

**What we will do:**
- Initialize `backend/` as a Node.js project (`npm init`)
- Install Express and Mongoose
- Create a minimal Express server (`server.js`)
- Connect to MongoDB using Mongoose
- Use environment variables via `dotenv`
- Run the server and confirm it works

**Concepts to learn:**
- What Node.js and npm are
- What Express is and how routing works
- What Mongoose is and how it maps to MongoDB collections
- What environment variables are and why we never hardcode secrets

---

### Lesson 3 — User Authentication (Backend) ✅
**Status:** Completed  
**Goal:** Implement user registration, login, and JWT-based authentication.

**What we will do:**
- Create a `User` Mongoose model
- Create `/api/auth/register` and `/api/auth/login` routes
- Hash passwords with bcrypt
- Issue and verify JSON Web Tokens (JWT)
- Protect routes with an auth middleware

**Concepts to learn:**
- What password hashing is and why plain-text passwords are dangerous
- How JWTs work (header, payload, signature)
- What middleware is in Express
- The difference between authentication and authorization

---

### Lesson 4 — Backend Testing ✅
**Status:** Completed  
**Goal:** Write automated tests for the auth routes using Jest and Supertest.

**What we will do:**
- Set up Jest and Supertest
- Write tests for the register and login endpoints
- Use mocked/isolated unit & API tests for fast offline execution

**Concepts to learn:**
- Why automated testing matters
- The difference between unit tests and integration tests
- What Supertest does and how it simulates HTTP requests

---

### Lesson 5 — Project Model & Protected CRUD API ✅
**Status:** Completed  
**Goal:** Create the data model and API for adding monitored projects (`Project`).

**What we will do:**
- Create a `Project` Mongoose model (`name`, `description`, `url`, `owner`, timestamps)
- Create protected CRUD routes under `/api/projects`
- Enforce JWT authentication and per-owner authorization on every endpoint

**Concepts to learn:**
- RESTful API design conventions
- Mongoose schemas, validation, and relationships
- How middleware chains work in Express

---

### Lesson 6 — SSRF-Safe Monitoring Service & Background Scheduler ✅
**Status:** Completed  
**Goal:** Build on-demand health checks, monitoring history, rolling statistics, incident tracking, and scheduled polling.

**What we will do:**
- Build SSRF-safe `monitoringService` and persist results in `MonitorCheck`
- Build background `monitoringScheduler` with graceful startup/shutdown lifecycle
- Add paginated history (`GET /api/projects/:id/checks`), rolling stats (`GET /api/projects/:id/stats`), and race-safe `Incident` detection/recovery (`GET /api/projects/:id/incidents`)

**Concepts to learn:**
- SSRF defense (blocking private/loopback/metadata IPs & pinning validated DNS)
- Background jobs and graceful shutdown in Node.js
- MongoDB aggregation pipelines and partial unique indexes

---

### Lesson 7 — Real-time Updates with Socket.IO ✅
**Status:** Completed  
**Goal:** Push live status updates to the frontend using authenticated WebSockets.

**What we will do:**
- Attach Socket.IO to the existing HTTP server with HS256 JWT handshake authentication and private `user:<id>` rooms
- Emit `monitor:check-completed`, `incident:opened`, and `incident:resolved` via `realtimeService`
- Connect the React frontend to subscribe cleanly, deduplicate events, and resync REST state on reconnect

**Concepts to learn:**
- The difference between HTTP (request/response) and WebSockets (persistent)
- How Socket.IO rooms and authenticated handshakes work
- Server-sent updates paired with REST as the source of truth

---

### Lesson 8 — Frontend Initialization ✅
**Status:** Completed  
**Goal:** Set up the React + Vite frontend with Tailwind CSS.

**What we will do:**
- Create the Vite + React app inside `frontend/`
- Install and configure Tailwind CSS
- Create Login, Register, and Protected Dashboard routes

**Concepts to learn:**
- What Vite is and why it's faster than Create React App
- How React component trees work
- What Tailwind CSS utility classes are

---

### Lesson 9 — Frontend Authentication Flow ✅
**Status:** Completed  
**Goal:** Implement login/register UI and store the JWT.

**What we will do:**
- Build login and register forms with client-side validation
- Connect Axios `apiClient` to Express auth routes with shared CORS configuration
- Persist the JWT for session continuity (noting `localStorage` XSS trade-offs vs `HttpOnly` cookies)
- Protect `/dashboard` and `/projects/:id` with React Router `ProtectedRoute`

**Concepts to learn:**
- How React state, context, and forms work
- Secure token storage trade-offs in browsers
- What React Router is and how protected routes work

---

### Lesson 10 — Complete Monitoring Dashboard & Real-Time UI ✅
**Status:** Completed  
**Goal:** Build the complete monitoring workspace with project CRUD, manual checks, stats, history, incidents, and live Socket.IO updates.

**What we will do:**
- Build Dashboard overview summary cards (`Total`, `UP`, `DOWN`, `Not Checked`, `Open Incidents`) and project cards
- Add project create/edit forms and confirmation delete dialogs
- Implement `/projects/:id` details view with manual **Check Now**, period-switchable check-based statistics (`24h`/`7d`/`30d`), paginated check history, and open/resolved incident history
- Connect `SocketContext` + `socketClient` for live event updates with REST fallback and Vitest verification

**Concepts to learn:**
- Consuming REST + Socket.IO together cleanly in React
- Handling loading, partial failures, pagination, and deduplicated real-time updates
- Frontend component & hook testing with Vitest and React Testing Library

---

## Phase 2 — Containerization & Deployment

### Lesson 11 — Docker Basics ✅
**Status:** Completed  
**Goal:** Write production Dockerfiles and `.dockerignore` files for the frontend and backend.

**What we did:**
- Created `backend/Dockerfile` (`node:24-alpine`, `npm ci --omit=dev`, `NODE_ENV=production`, non-root `node` user, `/api/health` Docker healthcheck, `node src/server.js` entrypoint preserving SIGTERM shutdown)
- Created multi-stage `frontend/Dockerfile` (Vite production build stage + `nginx:1.27-alpine` runtime with `nginx.conf` SPA fallback and `/healthz` healthcheck)
- Added `backend/.dockerignore` and `frontend/.dockerignore` to exclude `.env`, `node_modules`, and test suites

---

### Lesson 12 — Docker Compose ✅
**Status:** Completed  
**Goal:** Run the full stack (`frontend`, `backend`, `mongo`) with persistent storage, health checks, and isolated networking.

**What we did:**
- Created `docker-compose.yml` connecting `frontend` (`5173:80`), `backend` (`5000:5000`), and `mongo` (`mongo:8` internal only) on `signalstack-network`
- Configured `mongo_data` named volume for database persistence and `condition: service_healthy` startup ordering
- Documented local Compose configuration in root `.env.example` (kept `.env` excluded by `.gitignore` and preserved host Atlas support)

---

### Lesson 13 — CI/CD with GitHub Actions ✅
**Status:** Completed  
**Goal:** Automate testing, frontend builds, and Docker image validation on every push or PR to `main`.

**What we did:**
- Created `.github/workflows/ci.yml` with `backend-test` (`npm ci` + Jest), `frontend-test` (`npm ci` + Vitest + Vite production build), and `docker-build` (`docker compose config` + image build checks without pushing secrets or images)

---

### Lesson 14 — Kubernetes with Minikube ✅
**Status:** Completed (Manifests, Scripts, Documentation & Verification)  
**What Was Built:**
- Complete Kubernetes manifests in `infrastructure/kubernetes/`:
  - `signalstack` Namespace, `signalstack-config` ConfigMap, `secret.example.yaml` template (`secret.local.yaml` & `secrets/` gitignored)
  - MongoDB `StatefulSet` (`mongo:8`) with `volumeClaimTemplates` (`1Gi` PVC persisting `/data/db`), `mongosh` startup/readiness/liveness probes, and headless internal Service `signalstack-mongo:27017`
  - Express + Socket.IO Backend `Deployment` locked to `replicas: 1` (due to the single-process `monitoringScheduler`), `maxSurge: 0, maxUnavailable: 1`, `SIGTERM` graceful shutdown, `ClusterIP` internal Service `signalstack-backend:5000`, and `/api/health` startup/readiness/liveness probes
  - Nginx Frontend `Deployment` (`replicas: 2`, scalable) + Kubernetes Nginx ConfigMap proxying `/api/` and `/socket.io/` (WebSocket upgrade) to `signalstack-backend:5000`, `/healthz` probes, and `NodePort` Service (`30173`)
  - PowerShell Minikube helpers in `infrastructure/kubernetes/scripts/` (`build-images.ps1`, `deploy.ps1`, `status.ps1`, `delete.ps1`)
  - Comprehensive beginner-to-practical Kubernetes guide in `docs/KUBERNETES.md`
  - Updated frontend `resolveSocketUrl('/')` so Vite reverse-proxy builds connect cleanly over same-origin browser URLs without hardcoding internal cluster DNS names.

---

### Lesson 15 — Deployment Webhooks, Security Hardening & Production Readiness ✅
**Status:** Completed (Final Batch)  
**What Was Built:**
- `Deployment` Mongoose model (`backend/src/models/Deployment.js`) with unique `(project, provider, deploymentId)` compound index, validation, and ownership indexes.
- Provider-neutral HMAC-SHA256 webhook ingestion (`POST /api/webhooks/deployments`) via extensible `webhookAdapters/` (`genericAdapter.js`): constant-time `crypto.timingSafeEqual` verification on raw `64 KiB` bodies before JSON parsing, replay timestamp tolerance (`300s`), duplicate delivery ID / regression idempotency, and DB-verified project ownership.
- Ownership-protected `GET /api/projects/:id/deployments` (paginated, status/environment filtered) and `GET /api/projects/:id/deployments/:deploymentId`, plus Socket.IO `deployment:updated` live delivery to owner rooms.
- Frontend `DeploymentList` component + `ProjectDetailPage` filtering/pagination/live updates + `ProjectCard` latest deployment badge (`StatusBadge` updated for `succeeded`, `failed`, `in_progress`, `queued`, `canceled`).
- Final security hardening in `backend/src/app.js`: Helmet HTTP security headers, `express-rate-limit` on `/api/auth`, `/api/webhooks`, and `/api/projects/:id/check`, `100 KiB` JSON limit, `TRUST_PROXY` support, and centralized JSON error handling.
- Added [docs/WEBHOOKS.md](docs/WEBHOOKS.md) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and expanded backend Jest, frontend Vitest, and CI validation.

---

### Lesson 16 — External Cron Scheduler, Transactional Fencing & Free-Tier Production Launch ✅
**Status:** Completed (Live Deployment)  
**What Was Built:**
- Dual-mode scheduler (`internal` for local/Docker/K8s, `external` for serverless wakeups via `POST /api/internal/monitor-cycle` and `GET /api/internal/monitor-cycles/:executionId` authenticated with SHA-256 `crypto.timingSafeEqual`).
- Hardened distributed reliability in `monitoringScheduler.js`, `SchedulerLock.js`, `MonitorCheck.js`, `Incident.js`, and `MonitorCycleRun.js`: atomic lease acquisition & periodic renewal (`holderId` + `leaseGeneration`), fail-closed startup/trigger checks when MongoDB or transactions are unavailable, multi-document ACID transaction fencing (`$inc: { writeSequence: 1 }`) before committing `MonitorCheck` + `Incident` updates, and partial unique compound index `{ project: 1, executionId: 1 }` for safe retries without duplicate checks.
- Built free-tier Cloudflare Workers Cron trigger under `infrastructure/cloudflare-monitor/` (`*/5 * * * *`, `node --test` suite, bounded retries on `502`/`503`/`504`/timeouts, `fetch()` locked to `404`), `render.yaml` Render Free Blueprint, Compose single-node `--replSet rs0`, `CF_PAGES=1` Vite build safety guard, and real WiredTiger MongoDB replica-set integration suite (`npm run test:integration`) plus expanded 6-job CI pipeline.
- Deployed and verified live at ₹0 cost on Cloudflare Pages Free, Render Free, Cloudflare Workers Cron, and MongoDB Atlas `M0`.

---

## Notes & Reflections

> Add personal notes, questions, and "aha moments" here as you progress through the lessons.

