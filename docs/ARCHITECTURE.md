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
│   ┌───────────────┐  ┌──────────────────┐  ┌───────────────┐  │
│   │  Auth Routes  │  │  Monitor Routes  │  │  Socket.IO    │  │
│   │  /api/auth    │  │  /api/monitors   │  │  Real-time    │  │
│   └───────────────┘  └──────────────────┘  └───────────────┘  │
│                                                                 │
│   ┌─────────────────────────────────────────────────────────┐  │
│   │             Background Polling Service                  │  │
│   │   Pings each monitored URL every N seconds              │  │
│   │   Records response time and status code                 │  │
│   └────────────────────────┬────────────────────────────────┘  │
└────────────────────────────│────────────────────────────────────┘
                             │  Mongoose (ODM)
                             ▼
┌─────────────────────────────────────────────────────────────────┐
│                         MongoDB Database                        │
│                                                                 │
│   Collections:                                                  │
│   - users        (email, hashed password, createdAt)           │
│   - monitors     (name, url, interval, currentStatus)          │
│   - checks       (monitorId, responseTime, statusCode, time)   │
│   - incidents    (monitorId, startTime, resolvedAt, notes)     │
└─────────────────────────────────────────────────────────────────┘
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

     GET /api/monitors
     Headers: { Authorization: "Bearer eyJhbGci..." }

   The backend verifies the token before responding.
```

---

## Real-Time Flow (Socket.IO)

Standard HTTP is a **request/response** model — the client asks, the server answers, the connection closes. This is fine for fetching data, but it means the client has to keep asking ("polling") to see updates.

**WebSockets** solve this by keeping the connection open so the **server can push data to the client at any time**.

```
BACKEND Polling Service
  → pings https://api.example.com every 60 seconds
  → records: { status: "down", responseTime: null, time: "..." }
  → emits a Socket.IO event: "monitor:status_changed"

FRONTEND (React, Socket.IO client)
  → listening for "monitor:status_changed"
  → receives the event instantly
  → updates the UI without any page refresh
```

---

## Environment Variables

Sensitive values like database connection strings, JWT secret keys, and API keys **must never be hardcoded in source code**. Instead, they are stored in a `.env` file (which is listed in `.gitignore` and never committed to Git).

Example `.env` for the backend:
```
PORT=5000
MONGO_URI=mongodb://localhost:27017/signalstack
JWT_SECRET=a_very_long_random_secret_string
```

The backend reads these using the `dotenv` library: `process.env.JWT_SECRET`.

---

## Folder Responsibilities

| Folder | Responsibility |
|---|---|
| `frontend/` | React app — everything the user sees (plus Nginx image & static SPA bundle) |
| `backend/` | Express API — business logic, scheduler, Socket.IO, database access |
| `infrastructure/` | Kubernetes manifests and Minikube helper scripts (`infrastructure/kubernetes/`) |
| `docs/` | Architecture overview (`ARCHITECTURE.md`) and Kubernetes deployment guide (`KUBERNETES.md`) |

---

## Deployment Topologies

1. **Local Development:** Vite dev server (`:5173`) + Node server (`:5000`) + MongoDB / Atlas.
2. **Docker Compose (`docker-compose.yml`):** Single-host orchestration running `mongo:8`, `backend`, and `frontend` over a Compose bridge network.
3. **Kubernetes / Minikube (`infrastructure/kubernetes/`):**
   - `signalstack-mongo` StatefulSet (`1Gi` PVC, headless Service, internal only).
   - `signalstack-backend` Deployment (`replicas: 1` due to in-process `monitoringScheduler`, `ClusterIP:5000`, internal only).
   - `signalstack-frontend` Deployment (`replicas: 2`, `NodePort: 30173`) using a Kubernetes Nginx ConfigMap to proxy `/api/` and `/socket.io/` internally to `signalstack-backend:5000`.
   - Full guide: [KUBERNETES.md](./KUBERNETES.md).
