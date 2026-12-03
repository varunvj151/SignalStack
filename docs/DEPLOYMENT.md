# SignalStack — Production Deployment & Operations Guide

> [!IMPORTANT]
> Local Docker Compose and single-node Minikube validate containers and Kubernetes mechanics on a developer laptop, **not** production high availability. Real production hosting requires managed TLS, secret management, authenticated database clusters, backups, and external monitoring.

---

## 1. Realistic Production Architecture

```text
Internet Clients & CI/CD Webhooks
   │  HTTPS / WSS (TLS 1.2+ terminated at Reverse Proxy / Cloud Load Balancer / Ingress)
   ▼
Reverse Proxy / Load Balancer (e.g. Cloud LB, Nginx, Cloudflare, Caddy, or Kubernetes Ingress)
   ├─ Static UI & SPA ─────────▶ Frontend (CDN / Nginx static hosting, scalable N replicas)
   └─ /api/* & /socket.io/* ───▶ Backend API Pod / Container (1 replica while scheduler runs in-process)
                                    │
                                    ▼  TLS + SCRAM-SHA-256 auth + Private VPC / IP allowlist
                                 Managed MongoDB Atlas / Replica Set (automated snapshots)
```

**Critical scaling constraint:** Keep SignalStack backend at **1 running instance** (`replicas: 1`) until the background monitoring scheduler ([monitoringScheduler.js](file:///c:/Users/varun/OneDrive/Documents/flutter1/SignalStack/backend/src/services/monitoringScheduler.js)) is moved to an external coordinator and Socket.IO uses `@socket.io/redis-adapter`.

> [!TIP]
> For ₹0 free-tier deployments where the backend sleeps when idle (such as Render Free + MongoDB Atlas M0), set `MONITOR_SCHEDULER_MODE=external` with `MONITOR_TRIGGER_SECRET` and deploy the Cloudflare Workers Cron trigger documented in [docs/EXTERNAL_SCHEDULER.md](EXTERNAL_SCHEDULER.md).

---

## 2. Environment Variables & Secrets Configuration

Never commit `.env` or secret YAML files. Generate separate high-entropy secrets (at least 32 random bytes) for every secret purpose:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

| Variable | Where Used | Production Requirement |
| :--- | :--- | :--- |
| `NODE_ENV` | Backend | Must be `production` |
| `PORT` | Backend | Internal listen port (e.g. `5000`) |
| `MONGODB_URI` | Backend | Authenticated TLS connection string (`mongodb+srv://...` with least-privilege DB user) |
| `JWT_SECRET` | Backend | Cryptographically random 64+ hex char key (separate from `WEBHOOK_SECRET`; rotate periodically) |
| `JWT_EXPIRES_IN` | Backend | Short session window (e.g. `1h` or `15m`) |
| `WEBHOOK_SECRET` | Backend | Dedicated random 64+ hex char HMAC key shared out-of-band with CI/CD or provider automation |
| `WEBHOOK_TOLERANCE_SECONDS` | Backend | Replay window in seconds (`300` recommended) |
| `CORS_ORIGIN` | Backend | Exact HTTPS frontend origins only (e.g. `https://status.yourdomain.com`), **never `*`** |
| `TRUST_PROXY` | Backend | Set to `1` behind a single trusted reverse proxy/LB so rate limiting reads client `X-Forwarded-For` safely |
| `MONITOR_SCHEDULER_MODE` | Backend | `internal` (local/Docker/K8s) or `external` (disable `setInterval` and use Cloudflare Cron) |
| `MONITOR_TRIGGER_SECRET` | Backend + Worker | Separate random 64+ hex char secret authenticating `POST /api/internal/monitor-cycle` |
| `MONITOR_INTERVAL_MS` | Backend | Polling cadence in ms (e.g. `60000`–`300000`) |
| `MONITOR_CONCURRENCY` | Backend | Bounded concurrent target requests (`5`, max `20`) |
| `MONITOR_TIMEOUT_MS` | Backend | Target timeout (`10000`) |
| `VITE_API_BASE_URL` | Frontend **build-time** | Public HTTPS API URL (e.g. `https://api.yourdomain.com`) or `/` if same-origin reverse-proxied |
| `VITE_SOCKET_URL` | Frontend **build-time** | Same public HTTPS origin or `/` for same-origin Socket.IO WebSocket proxy |

---

## 3. Secure MongoDB Setup

1. **Authentication & Least Privilege:** Enable SCRAM-SHA-256 authentication on MongoDB. Create an application database user with `readWrite` permissions scoped strictly to the `signalstack` database (not root `clusterAdmin`).
2. **Network Isolation & TLS:** Enable TLS (`tls=true` / `mongodb+srv://`), and restrict database network access using VPC peering, private endpoints, Kubernetes `NetworkPolicy`, or strict Atlas IP allowlists.
3. **Schema Indexes:** Mongoose automatically creates schema indexes (`User`, `Project`, `MonitorCheck`, `Incident` partial unique index, `Deployment` unique compound index) when models initialize in development, or explicitly via a controlled startup/maintenance check (`await Promise.all([User.syncIndexes(), Project.syncIndexes(), MonitorCheck.syncIndexes(), Incident.syncIndexes(), Deployment.syncIndexes()])`) before rolling out breaking schema changes. Test any index changes on staging first because building unique indexes rejects conflicting legacy documents.

---

## 4. Domain, HTTPS & CORS Configuration

1. Point DNS `A`/`AAAA` (or `CNAME`) records for your domain (e.g. `app.yourdomain.com`) to your load balancer / Ingress.
2. Terminate HTTPS/TLS (Let's Encrypt / ACM / Cloudflare Full Strict) in front of Nginx and Express so JWTs (`Authorization: Bearer ...`), passwords, and webhook payloads never travel over plaintext HTTP.
3. Ensure the reverse proxy forwards WebSocket upgrade headers (`Upgrade`, `Connection: upgrade`, long read timeouts) for `/socket.io/`.
4. Set `CORS_ORIGIN=https://app.yourdomain.com` on the backend and rebuild frontend assets with `VITE_API_BASE_URL=/` and `VITE_SOCKET_URL=/` (same-origin) or `https://api.yourdomain.com`.

---

## 5. Configuring Deployment Webhooks Safely

1. Store `WEBHOOK_SECRET` in your CI/CD secrets vault (for example GitHub Actions Encrypted Secrets) **and** in your backend runtime Secret store — **never** in `frontend/.env` or `VITE_*` variables.
2. Configure your CI/CD pipeline (after deployment build/promote succeeds or fails) to POST signed JSON events to `https://your-domain/api/webhooks/deployments` with `X-SignalStack-Timestamp`, `X-SignalStack-Signature`, and a unique `X-SignalStack-Delivery-Id` as documented in [docs/WEBHOOKS.md](WEBHOOKS.md).
3. Rotate `WEBHOOK_SECRET` cleanly by updating CI secrets and backend Secrets together (keeping downtime brief or planning dual-secret overlap if zero-drop rotation is needed later).

---

## 6. Monitoring Logs, Health & Dependency Security

- **Health Endpoint:** Poll `GET /api/health` (`200 OK`) from your load balancer / Kubernetes `startupProbe`, `readinessProbe`, and `livenessProbe`.
- **Log Hygiene:** SignalStack logs error names/generic operational milestones only — never log `JWT_SECRET`, `WEBHOOK_SECRET`, `Authorization` headers, `X-SignalStack-Signature`, or passwords. Retain container stdout/stderr in a central log sink (CloudWatch, Loki, Datadog, etc.) with alerts on HTTP 5xx spikes or probe failures.
- **Dependencies:** Periodically run `npm audit --omit=dev` in `backend/` and `frontend/`. Note that `frontend` currently depends on `socket.io-client@^4.8.4` whose transitive `engine.io-client` -> `ws` package triggers an npm advisory (`GHSA-37g9-w4hg-h9qr` on Node runtime `ws`; unused in browser bundles where native `WebSocket` runs). Track upstream `socket.io-client` updates rather than downgrading blindly with `--force`.

---

## 7. MongoDB Backup & Restore

- **Managed Atlas:** Enable continuous cloud backups / scheduled snapshots and periodically test point-in-time restore into an isolated staging cluster.
- **Self-Hosted / Containerized MongoDB (`mongodump` / `mongorestore`):**
  ```bash
  # Backup compressed archive (never commit backups to Git)
  mongodump --uri="$MONGODB_URI" --archive=signalstack-backup-$(date +%F).gz --gzip

  # Restore cleanly into a target cluster (verify against staging first!)
  mongorestore --uri="$TARGET_MONGODB_URI" --archive=signalstack-backup-2026-12-02.gz --gzip --drop
  ```

---

## 8. Safe Application Updates & Rollbacks

### Update Checklist
1. Run backend Jest (`npm test -- --no-coverage`), frontend Vitest (`npm test`), and production frontend build (`npm run build`).
2. Take a fresh MongoDB snapshot/backup before applying schema or index changes.
3. Deploy the new backend container first (`replicas: 1`, `maxSurge: 0, maxUnavailable: 1`, `terminationGracePeriodSeconds: 30` lets `SIGTERM` stop the scheduler, drain HTTP/Socket.IO, and disconnect MongoDB before launching the new container).
4. Verify `GET /api/health` returns `200`, inspect startup logs for `MongoDB connected successfully` and `Monitoring scheduler started`, then roll out the frontend update.

### Fast Rollback
- **Docker Compose:** Pin prior image tags in `docker-compose.yml` or re-deploy previous Git commit tag + `docker compose up -d --build` (without `-v` so `mongo_data` stays intact).
- **Kubernetes:**
  ```powershell
  kubectl rollout history deployment/signalstack-backend -n signalstack
  kubectl rollout undo deployment/signalstack-backend -n signalstack
  kubectl rollout undo deployment/signalstack-frontend -n signalstack
  ```
- Note: MongoDB database backups are only restored via `mongorestore` if a breaking schema/data migration ran; code-only rollbacks preserve existing `MonitorCheck`, `Incident`, and `Deployment` documents seamlessly.
