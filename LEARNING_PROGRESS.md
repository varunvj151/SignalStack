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

### Lesson 1 — Project Setup & Architecture Planning 🟡
**Status:** In Progress  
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

### Lesson 2 — Backend Initialization 🔜
**Status:** Not Started  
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

### Lesson 3 — User Authentication (Backend) 🔜
**Status:** Not Started  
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

### Lesson 4 — Backend Testing 🔜
**Status:** Not Started  
**Goal:** Write automated tests for the auth routes using Jest and Supertest.

**What we will do:**
- Set up Jest and Supertest
- Write tests for the register and login endpoints
- Use an in-memory MongoDB instance for tests

**Concepts to learn:**
- Why automated testing matters
- The difference between unit tests and integration tests
- What Supertest does and how it simulates HTTP requests

---

### Lesson 5 — Monitor Model & API 🔜
**Status:** Not Started  
**Goal:** Create the data model and API for adding endpoints to monitor.

**What we will do:**
- Create a `Monitor` Mongoose model (name, URL, interval, status)
- Create CRUD routes: create, read, update, delete monitors
- Protect those routes with JWT auth middleware

**Concepts to learn:**
- RESTful API design conventions
- Mongoose schemas, validation, and relationships
- How middleware chains work in Express

---

### Lesson 6 — Uptime Polling Service 🔜
**Status:** Not Started  
**Goal:** Build the background service that pings monitored endpoints.

**What we will do:**
- Create a polling service using `setInterval` or a job scheduler
- Ping each monitor's URL and record response time and status code
- Save results to a `Check` collection in MongoDB

**Concepts to learn:**
- Background jobs in Node.js
- HTTP requests from the server side (using `axios` or `fetch`)
- How to structure time-series data in MongoDB

---

### Lesson 7 — Real-time Updates with Socket.IO 🔜
**Status:** Not Started  
**Goal:** Push live status updates to the frontend using WebSockets.

**What we will do:**
- Integrate Socket.IO into the Express server
- Emit events when a monitor's status changes
- Connect the frontend to receive these events

**Concepts to learn:**
- The difference between HTTP (request/response) and WebSockets (persistent)
- How Socket.IO rooms and events work
- Server-sent updates vs. client polling

---

### Lesson 8 — Frontend Initialization 🔜
**Status:** Not Started  
**Goal:** Set up the React + Vite frontend with Tailwind CSS.

**What we will do:**
- Create the Vite + React app inside `frontend/`
- Install and configure Tailwind CSS
- Create placeholder pages: Login, Register, Dashboard

**Concepts to learn:**
- What Vite is and why it's faster than Create React App
- How React component trees work
- What Tailwind CSS utility classes are

---

### Lesson 9 — Frontend Authentication Flow 🔜
**Status:** Not Started  
**Goal:** Implement login/register UI and store the JWT.

**What we will do:**
- Build login and register forms
- Call the backend auth API
- Store the JWT in localStorage or an HTTP-only cookie
- Protect routes with a React auth guard

**Concepts to learn:**
- How React state and forms work
- Secure token storage in the browser
- What React Router is and how protected routes work

---

### Lesson 10 — Dashboard UI 🔜
**Status:** Not Started  
**Goal:** Build the monitor dashboard — add, view, and delete monitors.

**What we will do:**
- Create the dashboard page
- Display real-time monitor status using Socket.IO events
- Add forms to create new monitors

**Concepts to learn:**
- How to consume a REST API from React (`fetch` / `axios`)
- State management for lists
- Real-time UI updates via Socket.IO events

---

## Phase 2 — Containerization & Deployment

### Lesson 11 — Docker Basics 🔜
**Status:** Not Started  
**Goal:** Write Dockerfiles for the frontend and backend.

---

### Lesson 12 — Docker Compose 🔜
**Status:** Not Started  
**Goal:** Run the full stack (frontend, backend, MongoDB) with one command.

---

### Lesson 13 — CI/CD with GitHub Actions 🔜
**Status:** Not Started  
**Goal:** Automate testing and building on every push to GitHub.

---

### Lesson 14 — Kubernetes with Minikube 🔜
**Status:** Not Started  
**Goal:** Deploy SignalStack to a local Kubernetes cluster.

---

## Notes & Reflections

> Add personal notes, questions, and "aha moments" here as you progress through the lessons.

