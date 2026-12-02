# SignalStack — Deployment Webhooks & Real-Time API Guide

SignalStack tracks actual deployment lifecycle events for externally hosted projects using a **provider-neutral (`generic`) HMAC-SHA256 webhook protocol** and a pluggable adapter registry (`backend/src/services/webhookAdapters/`).

> [!NOTE]
> **Implemented provider scope:** SignalStack currently implements and verifies the provider-neutral **`generic`** webhook adapter (`POST /api/webhooks/deployments` and `POST /api/webhooks/deployments/generic`). Hosting-provider-specific formats (such as Vercel, Netlify, or Render) are not claimed or bundled without verified signature specs; new providers can be added cleanly as adapters under `backend/src/services/webhookAdapters/`.

---

## 1. Webhook Ingestion Endpoint

- **Routes:**
  - `POST /api/webhooks/deployments` (uses default `generic` adapter)
  - `POST /api/webhooks/deployments/:provider` (supports `:provider = generic`)
- **Authentication:** Verified **without user JWTs** using cryptographic HMAC-SHA256 signatures and a replay timestamp tolerance window (`WEBHOOK_SECRET`, `WEBHOOK_TOLERANCE_SECONDS` defaulting to `300` seconds).
- **Body size limit:** `64 KiB` raw `application/json` buffer parsed **after** signature verification succeeds (`413 Payload Too Large` if exceeded; `400` if malformed JSON).

### Required Headers

| Header | Required | Format | Purpose |
| :--- | :--- | :--- | :--- |
| `Content-Type` | Yes | `application/json` | Required so raw webhook bytes are captured cleanly |
| `X-SignalStack-Timestamp` | Yes | Unix epoch **seconds** (10 digits, e.g. `1764680000`) | Prevents old signed requests from being replayed (`±300s` window) |
| `X-SignalStack-Signature` | Yes | `sha256=<64-hex-chars>` | HMAC-SHA256 digest of `"<timestamp>.<rawBody>"` keyed with `WEBHOOK_SECRET`, compared via `crypto.timingSafeEqual` |
| `X-SignalStack-Delivery-Id` | Recommended | Safe ID (`[a-zA-Z0-9._:-]`, max 128 chars) | Unique delivery identifier for strict idempotency across retries |

### Signature Formula

```text
signedPayload = "${timestamp}.${rawJsonBodyUtf8}"
signatureHeader = "sha256=" + HMAC_SHA256_HEX(secret = WEBHOOK_SECRET, message = signedPayload)
```

### Request JSON Fields

| Field | Required | Type / Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `projectId` | Yes | 24-character MongoDB ObjectId | Verified against MongoDB `Project`; owner is derived strictly from the DB record (any `owner` field in JSON is ignored) |
| `deploymentId` | Yes | String (`1–128`, `[a-zA-Z0-9._:-]`) | Unique per `(project, provider, deploymentId)` so updates mutate the deployment lifecycle in place |
| `status` | Yes | `queued`, `in_progress`, `succeeded`, `failed`, `canceled` | Also accepts aliases (`pending`, `building`, `deploying`, `running`, `ready`, `success`, `error`, `failure`, `cancelled`) |
| `event` | Optional | `deployment`, `deployment.created`, `deployment.updated`, `deployment.succeeded`, `deployment.failed`, `deployment.canceled` | Unsupported event names are rejected with HTTP `400` |
| `environment` | Optional | `production`, `preview`, `staging`, `development` | Defaults to `production` |
| `deploymentUrl` | Optional | Valid `http://` or `https://` URL (max 2048 chars) | Unsafe schemes such as `javascript:` or malformed strings are rejected with HTTP `400` |
| `commitSha` | Optional | `[a-zA-Z0-9._-]{4,64}` | Git commit identifier if supplied |
| `startedAt` | Optional | ISO-8601 date string / epoch ms | Defaults automatically on `in_progress`/completion if omitted |
| `completedAt` | Optional | ISO-8601 date string / epoch ms | Populated automatically for terminal states |
| `failureMessage` | Optional | String (sanitized, max 500 chars) | Control characters stripped cleanly |
| `deliveryId` | Optional | String (`1–128`) | Fallback when `X-SignalStack-Delivery-Id` header is not sent |

### Response Codes & Idempotency Rules

- **`201 Created`**: First webhook recorded for `(project, provider, deploymentId)`.
- **`200 OK` (`duplicate: false`)**: Existing deployment progressed (for example `in_progress` -> `succeeded`). Terminal deployments (`succeeded`, `failed`, `canceled`) ignore stale regression retries (`in_progress`) safely.
- **`200 OK` (`duplicate: true`)**: Duplicate delivery ID or identical unchanged payload ignored idempotently (no extra DB document and no duplicate Socket.IO broadcast).
- **`400` / `401` / `404` / `413` / `429` / `503`**: Invalid payload (`400`), missing/expired/invalid signature (`401`), unknown project (`404`), oversized body (`413`), rate limit exceeded (`429`), or `WEBHOOK_SECRET` unset (`503`).

---

## 2. Example Signed Webhook Test (PowerShell / Node)

```powershell
$webhookSecret = "your-configured-webhook-secret"
$projectId = "607f1f77bcf86cd799439099"
$timestamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$body = "{`"event`":`"deployment.succeeded`",`"projectId`":`"$projectId`",`"deploymentId`":`"dep_101`",`"environment`":`"production`",`"status`":`"succeeded`",`"deploymentUrl`":`"https://app.example.com`",`"commitSha`":`"a1b2c3d`"}"

$sig = node -e "const c=require('crypto'); process.stdout.write('sha256=' + c.createHmac('sha256', process.argv[1]).update(process.argv[2] + '.' + process.argv[3]).digest('hex'))" "$webhookSecret" "$timestamp" "$body"

Invoke-RestMethod `
  -Method Post `
  -Uri "http://localhost:5000/api/webhooks/deployments" `
  -Headers @{
    "X-SignalStack-Timestamp" = "$timestamp"
    "X-SignalStack-Signature" = "$sig"
    "X-SignalStack-Delivery-Id" = "deliv-101"
  } `
  -ContentType "application/json" `
  -Body $body
```

---

## 3. Authenticated Deployment History REST API

All endpoints under `/api/projects/:id/deployments*` require `Authorization: Bearer <jwt>` and enforce `{ _id: projectId, owner: req.user.id }` ownership (`404` if missing or owned by another user).

- **`GET /api/projects/:id/deployments?page=1&limit=10&status=succeeded&environment=production`**
  - Optional filters: `status`, `environment`.
  - Returns `{ success: true, data: { deployments: [...], pagination: { page, limit, totalRecords, totalPages } } }`.
- **`GET /api/projects/:id/deployments/:deploymentId`**
  - Matches MongoDB `_id` or provider `deploymentId` scoped strictly to the owned project.
  - Returns `{ success: true, data: { deployment: { ... } } }`.

---

## 4. Socket.IO Real-Time Event (`deployment:updated`)

When a deployment webhook creates or updates a record, the backend emits strictly to the project owner's private room (`user:<ownerId>`):

- **Event name:** `deployment:updated`
- **Sanitized Payload:**

```json
{
  "id": "674d...",
  "projectId": "607f1f77bcf86cd799439099",
  "provider": "generic",
  "deploymentId": "dep_101",
  "environment": "production",
  "status": "succeeded",
  "deploymentUrl": "https://app.example.com",
  "commitSha": "a1b2c3d",
  "startedAt": "2026-12-02T10:00:00.000Z",
  "completedAt": "2026-12-02T10:01:30.000Z",
  "failureMessage": null,
  "eventReceivedAt": "2026-12-02T10:01:31.000Z"
}
```

Secrets, signatures, raw headers, and arbitrary provider metadata are never persisted or emitted.
