# SignalStack — Architecture Overview

This document explains how the different parts of SignalStack fit together and how data flows through the system.

---

## High-Level Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                          USER'S BROWSER                         │
│                                                                 │
│   ┌─────────────────────────────────────────────────────────┐  │
│   │              React Frontend  (Vite)                     │  │
│   │   - Pages: Login, Register, Dashboard, Incidents        │  │
│   │   - Talks to the backend via HTTP (REST API)            │  │
│   │   - Receives real-time updates via Socket.IO            │  │
│   └────────────────────────┬────────────────────────────────┘  │
└────────────────────────────│────────────────────────────────────┘
                             │  HTTP / WebSocket
                             ▼
┌─────────────────────────────────────────────────────────────────┐
│                   Node.js + Express Backend                     │
│                                                                 │
│   ┌───────────────┐  ┌──────────────────┐  ┌─────────────────────────┐  │
│   │  Auth Routes  │  │ Project & Mon.   │  │ Webhooks, Cron & Socket │  │
│   │  /api/auth    │  │ /api/projects    │  │ /api/webhooks,/internal │  │
│   └───────────────┘  └──────────────────┘  └─────────────────────────┘  │
│                                                                           │
│   ┌────────────────────────────────────────────────────────────────────┐  │
│   │  Background Monitoring Scheduler + Deployment Webhook Processor    │  │
│   │  - SSRF-safe checks, uptime stats, incident detection/recovery     │  │
│   │  - HMAC-SHA256 webhook verification & idempotent deploy tracking   │  │
│   └────────────────────────┬───────────────────────────────────────────┘  │
└────────────────────────────│──────────────────────────────────────────────┘
                             │  Mongoose (ODM)
                             ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                         MongoDB Database                                │
│                                                                         │
│   Collections:                                                          │
│   - users            (name, email, hashed password, timestamps)             │
│   - projects         (name, description, url, owner, timestamps)            │
│   - monitorchecks    (project, status, statusCode, executionId, ...)        │
│   - incidents        (project, status open/resolved, failureCount, ...)     │
│   - deployments      (project, owner, provider, deploymentId, status, ...)  │
│   - schedulerlocks   (lockKey, holderId, leaseGeneration, writeSequence)    │
│   - monitorcycleruns (executionId, status, persistedChecks, 7d TTL)         │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## The Three Main Layers

### 1. Frontend — React + Vite

The frontend is what the user sees and interacts with in their browser.

- Built with **React**, a JavaScript library for building user interfaces using reusable components.
- **Vite** is the build tool — it bundles and serves the React code extremely fast during development.
- **Tailwind CSS** provides utility classes (e.g., `bg-blue-500`, `text-lg`) so you can style components directly in JSX without writing separate CSS files.
- The frontend **never talks directly to the database**. It always talks to the backend through the REST API.
- For real-time data (live uptime status), it opens a persistent WebSocket connection via **Socket.IO**.

**Runs on:** `http://localhost:5173` (development)

---

### 2. Backend — Node.js + Express

The backend is the brain of the application. It handles business logic, enforces rules, and is the only layer that talks to the database.

- **Node.js** is a JavaScript runtime that lets you run JavaScript outside the browser — on the server.
- **Express** is a minimal web framework for Node.js. It makes it easy to define routes (URL endpoints) that respond to HTTP requests.
- **Mongoose** is an Object Document Mapper (ODM) — it lets you define schemas and interact with MongoDB using JavaScript objects instead of raw database queries.
- **JWT (JSON Web Token)** is used for authentication. After login, the server issues a signed token. The browser includes this token in future requests to prove identity.
- **bcrypt** is used to hash passwords before storing them so that even if the database is compromised, plain-text passwords are never exposed.
- **Socket.IO** runs alongside Express to handle WebSocket connections for real-time communication.

**Runs on:** `http://localhost:5000` (development)

---

### 3. Database — MongoDB

MongoDB is a **NoSQL document database**. Instead of tables and rows (like SQL), it stores data as **collections of JSON-like documents**.

- Each **collection** is similar to a table in a SQL database.
- Each **document** is similar to a row, but it's a flexible JSON object.
- **Mongoose** adds structure to MongoDB by letting you define schemas — rules about what fields a document must have.

**Runs on:** `mongodb://localhost:27017` (local) or MongoDB Atlas (cloud)

---

## How an HTTP Request Flows Through the System

Let's trace a real example: **A user logs in.**

```
1. USER ACTION
   The user types their email and password into the login form
   and clicks "Sign In".

        │
        ▼

2. FRONTEND (React)
   The React component calls the backend API:

     POST http://localhost:5000/api/auth/login
     Body: { "email": "user@example.com", "password": "secret123" }

        │  HTTP Request (over the network)
        ▼

3. BACKEND — Express Router
   Express receives the request on the POST /api/auth/login route.
   It passes it to the login controller function.

        │
        ▼

4. BACKEND — Controller Logic
   a. Find the user in MongoDB by email.
   b. Use bcrypt to compare the submitted password
      with the stored hashed password.
   c. If they match → generate a JWT signed with a secret key.
   d. If they don't match → return a 401 Unauthorized error.

        │  Mongoose query
        ▼

5. DATABASE (MongoDB)
   MongoDB looks up the user document by email and returns it
   to the backend.

        │  Result returned to backend
        ▼

6. BACKEND — Response
   The backend sends a JSON response back to the frontend:

     HTTP 200 OK
     Body: { "token": "eyJhbGci..." }

        │  HTTP Response
        ▼

7. FRONTEND (React)
   React receives the token and stores it
   (e.g., in localStorage or memory).
   The user is now redirected to the Dashboard.

        │
        ▼

8. SUBSEQUENT REQUESTS
   For every future API call (e.g., fetching monitors),
   the frontend includes the token in the Authorization header:

     GET /api/projects
     Headers: { Authorization: "Bearer eyJhbGci..." }

   The backend verifies the JWT before responding and scopes all queries by `owner`.
```

---

## Complete End-to-End Platform Flow

1. **Project Registration & Ownership:** An authenticated user creates a project (`POST /api/projects`) with a validated HTTP/HTTPS target URL.
2. **Scheduled & Manual Health Probing:** The backend monitoring scheduler (`monitoringScheduler.js`) and manual `Check Now` endpoint probe public targets safely through `ssrfGuard.js` (DNS resolution checks + IP pinning + no redirect following + body discard) and store `MonitorCheck` records.
3. **Statistics & Incident Lifecycle:** Rolling `24h` / `7d` / `30d` uptime statistics aggregate `MonitorCheck` results, while `incidentService` atomically opens an `Incident` on first failure (`status: 'open'`) and resolves it on recovery (`status: 'resolved'`, `durationMs`).
4. **Live Socket.IO Updates:** After DB persistence, `realtimeService` pushes sanitized events (`monitor:check-completed`, `incident:opened`, `incident:resolved`, and `deployment:updated`) strictly to the authenticated owner's private `user:<id>` room.
5. **Deployment Webhook Pipeline:** External CI/CD or provider automation sends signed JSON to `POST /api/webhooks/deployments` (`X-SignalStack-Signature`, `X-SignalStack-Timestamp`). After HMAC-SHA256 verification and replay protection, `deploymentService` verifies the target `Project` exists in MongoDB, updates or creates a `Deployment` record idempotently, and emits `deployment:updated` to the dashboard.

---

## Real-Time Flow (Socket.IO)

Standard HTTP handles initial loading and mutations, while authenticated Socket.IO WebSockets (`{ auth: { token } }`) push live changes cleanly:

```text
BACKEND Monitoring / Webhook Service
  → persists MonitorCheck / Incident / Deployment in MongoDB
  → emits sanitized event to room `user:<ownerId>`:
      - monitor:check-completed
      - incident:opened / incident:resolved
      - deployment:updated

FRONTEND (React, Socket.IO client)
  → connects when authenticated and listens in DashboardPage & ProjectDetailPage
  → updates UI immediately and re-fetches authoritative REST data on reconnect
```

---

## Environment Variables

Sensitive values like database connection strings, JWT secret keys, and API keys **must never be hardcoded in source code**. Instead, they are stored in a `.env` file (which is listed in `.gitignore` and never committed to Git).

Example `.env` for the backend:
```
PORT=5000
MONGODB_URI=mongodb://localhost:27017/signalstack
JWT_SECRET=a_very_long_random_secret_string
```

The backend reads these using the `dotenv` library: `process.env.JWT_SECRET`.

---

## Folder Responsibilities

| Folder / File | Responsibility |
|---|---|
| `frontend/` | React app — everything the user sees (plus Nginx image & static SPA bundle) |
| `backend/` | Express API — business logic, scheduler, ACID fencing, Socket.IO, database access |
| `infrastructure/cloudflare-monitor/` | Cloudflare Workers Cron (`*/5 * * * *`) triggering `POST /api/internal/monitor-cycle` |
| `infrastructure/kubernetes/` | Kubernetes manifests and Minikube helper scripts |
| `render.yaml` | Render Free Blueprint configuration for the backend service |
| `docs/` | Architecture, external scheduler, webhooks, Kubernetes, and production readiness guides |

---

## Deployment Topologies

1. **Local Development:** Vite dev server (`:5173`) + Node server (`:5000`) + MongoDB / Atlas.
2. **Docker Compose (`docker-compose.yml`):** Single-host orchestration running `mongo:8 --replSet rs0`, `backend`, and `frontend` over a Compose bridge network.
3. **Kubernetes / Minikube (`infrastructure/kubernetes/`):**
   - `signalstack-mongo` StatefulSet (`1Gi` PVC, headless Service, internal only).
   - `signalstack-backend` Deployment (`replicas: 1` due to in-process `monitoringScheduler`, `ClusterIP:5000`, internal only).
   - `signalstack-frontend` Deployment (`replicas: 2`, `NodePort: 30173`) using a Kubernetes Nginx ConfigMap to proxy `/api/` and `/socket.io/` internally to `signalstack-backend:5000`.
   - Guides: [WEBHOOKS.md](./WEBHOOKS.md), [KUBERNETES.md](./KUBERNETES.md), and [DEPLOYMENT.md](./DEPLOYMENT.md).
4. **Free-Tier Cloud Production (₹0):**
   - Frontend hosted on Cloudflare Pages Free (`VITE_API_BASE_URL` & `VITE_SOCKET_URL` pointing to Render).
   - Backend hosted on Render Free (`MONITOR_SCHEDULER_MODE=external`, `TRUST_PROXY=1`).
   - Cloudflare Workers Cron (`infrastructure/cloudflare-monitor`) invoking `/api/internal/monitor-cycle` every 5 minutes against MongoDB Atlas `M0` 3-node replica set with `SchedulerLock` lease fencing and multi-document ACID transactions.
   - Guide: [EXTERNAL_SCHEDULER.md](./EXTERNAL_SCHEDULER.md).
