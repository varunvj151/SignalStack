# SignalStack

> A real-time application monitoring and incident-tracking platform built on the MERN stack with JWT authentication, SSRF-safe health checks, background scheduling, and Socket.IO live updates.

---

## Features

| Feature | Status |
|---|---|
| User registration & login (JWT + bcrypt) | ✅ Implemented |
| Add, edit, and delete monitored projects | ✅ Implemented |
| SSRF-protected manual & scheduled health checks | ✅ Implemented |
| Paginated check history & rolling uptime/latency stats | ✅ Implemented |
| Automatic incident detection & recovery | ✅ Implemented |
| Real-time dashboard updates via Socket.IO | ✅ Implemented |
| Frontend Vitest & backend Jest test suites | ✅ Implemented |
| Dockerfiles, Docker Compose & GitHub Actions CI | ✅ Implemented |
| Signed deployment webhooks & deployment history viewer | ✅ Implemented |
| Helmet, rate limiting & strict JSON error security hardening | ✅ Implemented |
| Kubernetes manifests & Minikube deployment | ✅ Implemented |

---

## Technology Stack

| Layer | Technology |
|---|---|
| **Frontend** | React 19 + Vite + Tailwind CSS + React Router + Axios |
| **Backend** | Node.js + Express 5 + Mongoose |
| **Database** | MongoDB / MongoDB Atlas |
| **Authentication** | bcryptjs + HS256 JSON Web Tokens (JWT) |
| **Real-time** | Socket.IO (`socket.io` + `socket.io-client`) |
| **Containers & CI** | Docker, Docker Compose, Nginx, GitHub Actions |
| **Testing** | Backend: Jest + Supertest · Frontend: Vitest + React Testing Library |

---

## Project Structure

```text
SignalStack/
├── backend/                  # Express API, MongoDB models, SSRF-safe monitor, scheduler & Socket.IO
│   ├── src/
│   │   ├── config/           # database.js, cors.js, socket.js, deploymentConstants.js
│   │   ├── controllers/      # authController.js, projectController.js, webhookController.js
│   │   ├── middleware/       # authMiddleware.js, rateLimitMiddleware.js
│   │   ├── models/           # User.js, Project.js, MonitorCheck.js, Incident.js, Deployment.js
│   │   ├── routes/           # authRoutes.js, projectRoutes.js, webhookRoutes.js
│   │   ├── services/         # monitoringService, monitoringScheduler, statsService, incidentService, deploymentService, realtimeService, webhookAdapters/
│   │   └── utils/            # urlValidator.js, ssrfGuard.js
│   └── .env.example
├── frontend/                 # React + Vite SPA
│   ├── src/
│   │   ├── components/       # Navbar, ProtectedRoute, ProjectCard, ProjectForm, StatsCards, CheckHistory, IncidentList, DeploymentList, etc.
│   │   ├── context/          # AuthContext, SocketContext
│   │   ├── pages/            # LoginPage, RegisterPage, DashboardPage, ProjectDetailPage
│   │   ├── services/         # apiClient, authService, projectService, socketClient
│   │   └── utils/            # tokenStorage, validation, formatters
│   └── .env.example
├── .github/workflows/ci.yml  # GitHub Actions CI (tests, frontend build, Docker & Kubernetes validation)
├── docs/                     # ARCHITECTURE.md, WEBHOOKS.md, KUBERNETES.md, DEPLOYMENT.md
├── infrastructure/
│   └── kubernetes/           # Namespace, ConfigMap, Secret template, MongoDB StatefulSet, Deployments, Services, scripts
├── docker-compose.yml        # Runs mongo, backend, and frontend together
├── .env.example              # Root Docker Compose environment template
├── README.md
└── LEARNING_PROGRESS.md
```

---

## Environment Configuration

Never commit `.env` files or secrets. Copy each `.env.example` template locally before starting:

### 1. Backend (`backend/.env`)

Copy `backend/.env.example` to `backend/.env` and configure:

| Variable | Description | Example / Default |
|---|---|---|
| `MONGODB_URI` | MongoDB connection string | `mongodb+srv://...` |
| `PORT` | HTTP + Socket.IO server port | `5000` |
| `JWT_SECRET` | Long random secret key used to sign/verify HS256 JWTs | *(32+ random bytes)* |
| `JWT_EXPIRES_IN` | Token expiration window | `1h` |
| `CORS_ORIGIN` | Allowed frontend origin(s), comma-separated | `http://localhost:5173` |
| `MONITOR_INTERVAL_MS` | Background check interval in ms | `300000` |
| `MONITOR_CONCURRENCY` | Max parallel project checks per cycle | `5` |
| `MONITOR_TIMEOUT_MS` | HTTP request timeout per check in ms | `10000` |
| `WEBHOOK_SECRET` | HMAC-SHA256 secret for deployment webhooks | *(32+ random bytes)* |
| `WEBHOOK_TOLERANCE_SECONDS` | Replay window in seconds for webhook timestamps | `300` |
| `TRUST_PROXY` | Set to `1` when behind Nginx / Kubernetes / cloud LB | *(empty / `1`)* |

### 2. Frontend (`frontend/.env`)

Copy `frontend/.env.example` to `frontend/.env` and configure:

| Variable | Description | Example / Default |
|---|---|---|
| `VITE_API_BASE_URL` | Base URL of the Express API | `http://localhost:5000` |
| `VITE_SOCKET_URL` | Optional Socket.IO URL (defaults to `VITE_API_BASE_URL`) | `http://localhost:5000` |

Never store JWT secrets, database credentials, or private server keys in `VITE_*` variables.

---

## Setup and Running Locally

### Backend Setup & Commands

```bash
cd backend
npm install
cp .env.example .env   # Fill in MONGODB_URI, JWT_SECRET, CORS_ORIGIN
npm run dev            # Runs Express + Socket.IO + Scheduler on http://localhost:5000
npm test               # Runs Jest unit and API integration tests
```

### Frontend Setup & Commands

```bash
cd frontend
npm install
cp .env.example .env   # Ensure VITE_API_BASE_URL matches backend PORT
npm run dev            # Runs Vite dev server on http://localhost:5173
npm run build          # Builds production bundle into frontend/dist
npm test               # Runs Vitest component and unit tests
```

Ensure `CORS_ORIGIN` in `backend/.env` includes `http://localhost:5173` so browser REST requests and Socket.IO WebSocket handshakes succeed.

---

## Dashboard Functionality

- **Authentication & Protected Routes:** `/register` and `/login` validate inputs, connect to `/api/auth/register` and `/api/auth/login`, persist the returned JWT in `localStorage`, attach `Authorization: Bearer <token>` via Axios interceptors, and protect `/dashboard` and `/projects/:id`.
- **Dashboard Overview (`/dashboard`):** Summary KPI strip displaying Total Projects, UP Websites, DOWN Websites, Not Checked projects (`NOT CHECKED`, never defaulted to UP), and Open Incidents, alongside project cards with quick **Check Now**, **View details**, **Edit**, and **Delete** (confirmed) controls.
- **Project Details (`/projects/:id`):**
  - **Manual Check Now:** Per-project loading lock prevents duplicate requests and distinguishes HTTP `4xx`/`5xx` responses (`Server responded ... DOWN`) from DNS, timeout, TLS, and connection failures (`Server could not be reached`).
  - **Monitoring Statistics:** Rolling `24h`, `7d`, and `30d` check-based metrics (`uptimePercentage`, `totalChecks`, `successfulChecks`, `failedChecks`, `averageResponseTimeMs`), rendering `null` uptime/latency safely as `N/A`.
  - **Check History & Incidents:** Paginated check records (`GET /api/projects/:id/checks`) and open/resolved outage records (`GET /api/projects/:id/incidents`).

---

## Socket.IO Real-Time Integration

- **Authentication & Rooms:** `socketClient` connects **only when authenticated**, sending `{ auth: { token } }` in the Socket.IO handshake (`src/config/socket.js`). The server verifies HS256 JWT `sub` claims and joins sockets exclusively to private `user:<authenticatedUserId>` rooms. Clients disconnect cleanly on logout.
- **Subscribed Events (matching `backend/src/services/realtimeService.js`):**
  - `monitor:check-completed` (`{ projectId, status, statusCode, responseTimeMs, isReachable, errorType, checkedAt }`) — updates latest project status, check telemetry, and statistics without a page reload.
  - `incident:opened` (`{ incidentId, projectId, startedAt, status, failureCount, lastErrorType }`) — updates open incident badges and counts while deduplicating repeated/reordered events.
  - `incident:resolved` (`{ incidentId, projectId, startedAt, resolvedAt, durationMs, status, failureCount }`) — updates incident resolution details and dashboard open incident counters.
  - `deployment:updated` (`{ id, projectId, provider, deploymentId, environment, status, deploymentUrl, commitSha, startedAt, completedAt, failureMessage, eventReceivedAt }`) — updates project deployment history and latest deployment badge without emitting raw webhook payloads or secrets.
- **Deployment Webhooks & History:** External systems send HMAC-SHA256 signed deployment lifecycle events to `POST /api/webhooks/deployments` (`X-SignalStack-Signature`, `X-SignalStack-Timestamp`). Verified events are stored idempotently per `(project, provider, deploymentId)` and exposed via `GET /api/projects/:id/deployments`. See [docs/WEBHOOKS.md](docs/WEBHOOKS.md) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
- **Reliability:** REST API and MongoDB remain the source of truth. Socket connection failures degrade gracefully to REST-only mode, and reconnection triggers REST refreshes to recover any missed events.

---

## Docker, Docker Compose & CI/CD

### Understanding the Container Concepts (Beginner Guide)

- **Image vs. Container:** A Docker **image** is a read-only blueprint packaged with your code, runtime (like Node.js 24 or Nginx), and installed dependencies. A **container** is a live running instance created from that image.
- **Why three separate containers?** SignalStack splits `frontend` (Nginx serving built React files), `backend` (Node.js + Express + Socket.IO API), and `mongo` (MongoDB database) into dedicated containers so each layer stays isolated, easy to scale or replace, and runs only what it needs.
- **Why `mongo` instead of `localhost` inside Compose:** Each container has its own `localhost` loopback interface. Inside Docker Compose's shared internal bridge network (`signalstack-network`), services discover each other by **service name**, so the backend reaches MongoDB at `mongodb://mongo:27017/signalstack` while `mongo` stays private and unexposed on your host machine.
- **What a Docker volume does:** Containers are ephemeral—when a container is deleted, files inside its writable layer vanish. The named volume `mongo_data` (mounted at `/data/db` inside `mongo`) stores database files safely outside the container so your projects, checks, and incidents survive restarts and rebuilds.
- **Health checks & `depends_on`:** A `healthcheck` periodically verifies that a service is actually ready (`mongosh` ping for `mongo`, `GET /api/health` for `backend`, `GET /healthz` for `frontend`). Using `depends_on` with `condition: service_healthy` makes `backend` wait until `mongo` accepts connections before starting, and makes `frontend` wait until `backend` is healthy.
- **Local dev vs. production containers:** During local dev (`npm run dev`), Node/Vite watch files and include dev dependencies (`nodemon`, `vitest`, `jest`). Production containers use multi-stage builds (`frontend/Dockerfile` compiles React into static files served by `nginx:1.27-alpine`) and `npm ci --omit=dev` as a non-root user (`node`) with `.dockerignore` keeping `.env` secrets, `node_modules`, and test suites out of the images.
- **Why Vite variables are build-time values:** `VITE_API_BASE_URL` and `VITE_SOCKET_URL` are inlined directly into static JavaScript files when `npm run build` runs inside `frontend/Dockerfile`—they are not read at runtime in Nginx. Also, because your **browser** executes the React code outside Docker, those URLs must point to `http://localhost:5000` (the host-mapped backend port), not `http://backend:5000`.
- **GitHub Actions CI (`.github/workflows/ci.yml`):** Automatically runs on every push or pull request to `main`. It runs three jobs: backend Jest tests, frontend Vitest tests + Vite production build, and Docker Compose validation plus backend/frontend Docker image builds (without pushing images or requiring production secrets).

### Docker Compose Setup & Commands

1. **Create root `.env` from `.env.example`:**
   ```bash
   cp .env.example .env
   ```
   Generate a strong local JWT secret and set `JWT_SECRET=` in your root `.env`:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
   *(You can still run the backend outside Compose against MongoDB Atlas using `backend/.env`.)*

2. **Build and start all services (`mongo`, `backend`, `frontend`):**
   ```bash
   docker compose up -d --build
   ```
   Once healthy, open the frontend at `http://localhost:5173` (backend REST & Socket.IO run on `http://localhost:5000`).

3. **Check container and health status:**
   ```bash
   docker compose ps
   ```

4. **View logs for an individual service:**
   ```bash
   docker compose logs -f backend
   docker compose logs -f frontend
   docker compose logs -f mongo
   ```

5. **Rebuild after code or `VITE_*` changes:**
   ```bash
   docker compose up -d --build
   ```

6. **Stop services WITHOUT deleting MongoDB data:**
   ```bash
   docker compose down
   ```

7. **Stop services AND remove volumes (WARNING: deletes all local MongoDB data!):**
   ```bash
   docker compose down -v
   ```

*(If your system uses the standalone `docker-compose` command instead of `docker compose`, substitute `docker-compose` in the commands above.)*

---

## Kubernetes with Minikube (Local Cluster Deployment)

SignalStack includes production-style local Kubernetes manifests under `infrastructure/kubernetes/` and a complete beginner-to-practical guide in [docs/KUBERNETES.md](docs/KUBERNETES.md).

### Architecture Highlights
- **Namespace:** All resources live in `signalstack`.
- **Database (`StatefulSet`):** `signalstack-mongo` (`mongo:8`) persists `/data/db` on a `1Gi` `ReadWriteOnce` PersistentVolumeClaim (`mongodb-data-signalstack-mongo-0`) behind an internal headless Service (`signalstack-mongo:27017`).
- **Backend (`Deployment`, strict `replicas: 1`):** `signalstack-backend` connects over internal cluster DNS (`ClusterIP:5000`) with `/api/health` startup/readiness/liveness probes, `ConfigMap` (`signalstack-config`), and `Secret` (`signalstack-secret`). `replicas` must remain `1` because `monitoringScheduler` runs in-process without distributed coordination.
- **Frontend (`Deployment`, `replicas: 2`):** `signalstack-frontend` serves the React SPA through Nginx (`NodePort: 30173`), proxying `/api/` and `/socket.io/` (WebSockets) internally to `signalstack-backend:5000`.

### Quick Start Commands (PowerShell)

```powershell
# 1. Start Minikube with laptop-friendly resources (2 CPUs / 2.5 GiB RAM)
minikube start --driver=docker --cpus=2 --memory=2560mb

# 2. Build K8s images (`VITE_API_BASE_URL=/`, `VITE_SOCKET_URL=/`) & load into Minikube
.\infrastructure\kubernetes\scripts\build-images.ps1

# 3. Create JWT secret (never committed) and deploy manifests
kubectl apply -f infrastructure/kubernetes/namespace.yaml
$jwt = -join ((1..32) | ForEach-Object { "{0:x2}" -f (Get-Random -Maximum 256) })
kubectl create secret generic signalstack-secret -n signalstack --from-literal=JWT_SECRET=$jwt
.\infrastructure\kubernetes\scripts\deploy.ps1

# 4. Access in browser (matches default CORS_ORIGIN immediately)
kubectl port-forward -n signalstack svc/signalstack-frontend 5173:80
```

See [docs/KUBERNETES.md](docs/KUBERNETES.md) for Kubernetes concept explanations, probe/failure lifecycles, rolling updates, rollbacks, scaling, persistence tests, and troubleshooting commands.

---

## Known Limitations

- **Client JWT storage (`localStorage`):** Persisting JWTs in `localStorage` is convenient for this learning build but carries XSS exposure if untrusted script executes in the origin. Production deployments should use `HttpOnly; Secure; SameSite` cookies with CSRF protection.
- **Check-based uptime metric:** `uptimePercentage` reflects `successfulChecks / totalChecks` over the selected window rather than time-weighted SLA duration.
- **Single-process backend scheduler & Socket.IO adapter:** Default in-process scheduler locks and Socket.IO rooms operate within one Node process; for free-tier serverless/sleeping cloud hosting (Render Free + MongoDB Atlas), see [docs/EXTERNAL_SCHEDULER.md](docs/EXTERNAL_SCHEDULER.md) for the Cloudflare Workers Cron (`MONITOR_SCHEDULER_MODE=external`) setup with MongoDB `SchedulerLock` coordination.
- **Offline test suite scope:** Automated backend Jest and frontend Vitest suites mock MongoDB models / REST calls (`authService` / `projectService`) and outbound target HTTP probes; full browser E2E testing against live MongoDB Atlas requires valid Atlas network access and `.env` configuration.
