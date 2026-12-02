# SignalStack on Kubernetes (Minikube Guide)

This guide explains Kubernetes concepts from first principles using **SignalStack** as a concrete, running architecture, and documents the exact Minikube deployment workflow in `infrastructure/kubernetes/`.

---

## 1. Docker vs Docker Compose vs Kubernetes

| Dimension | Docker (Single Container) | Docker Compose (`docker-compose.yml`) | Kubernetes (`infrastructure/kubernetes/`) |
| :--- | :--- | :--- | :--- |
| **Scope** | Runs one container on one machine | Orchestrates a small set of containers on one host | Orchestrates containers across a cluster of nodes |
| **Self-healing** | Basic restart policies (`restart: unless-stopped`) | Host-local restart policies | Control loops continuously watch Pods, reschedule failed Pods, and gate traffic using readiness probes |
| **Networking** | Port mapping / bridge network | Shared Docker DNS (`backend:5000`, `mongo:27017`) | Cluster-wide Service DNS (`signalstack-backend.signalstack.svc.cluster.local`), `ClusterIP`, `NodePort`, headless Services |
| **Configuration** | `.env` file & `-e` flags | Compose `env_file` & `environment` | Declarative `ConfigMap` (non-secret) and `Secret` (sensitive values) objects |
| **Scaling & Updates** | Manual container recreation | `docker compose up -d --scale ...` on single host | Zero-downtime rolling updates, revision rollback (`kubectl rollout undo`), declarative replica counts |
| **Storage** | Named volumes on local Docker engine | Local named volume (`signalstack-mongo-data`) | Abstracted `PersistentVolume` + `PersistentVolumeClaim` (or StatefulSet `volumeClaimTemplates`) |

---

## 2. Core Kubernetes Concepts (Explained Through SignalStack)

> [!NOTE]
> Short analogies help build mental models, though Kubernetes behavior always comes down to **reconciling desired state (YAML specs stored in etcd) with actual cluster state**.

### Cluster, Node, and Control Plane
- **Cluster:** A set of machines working together as one orchestration platform. Locally, Minikube creates a single-node Kubernetes cluster inside Docker Desktop (or a VM).
- **Control Plane (the "Air Traffic Control"):** Runs system components that store desired state and decide what goes where:
  - `kube-apiserver`: Front door for all `kubectl` commands and internal status updates.
  - `etcd`: Key-value database storing the entire cluster's desired state (Deployments, Services, Secrets, etc.).
  - `kube-scheduler`: Picks a Node for every new Pod that satisfies its CPU/memory `requests`.
  - `kube-controller-manager`: Runs reconciliation loops (e.g., if `replicas: 2` is desired and 1 Pod dies, create 1 replacement).
- **Worker Node:** Runs `kubelet` (starts/stops containers via Docker/containerd and runs probes), `kube-proxy` (maintains Service virtual IP routing rules), and application Pods. In Minikube, the single Node acts as both control plane and worker.

### Namespace (`signalstack`)
- A virtual folder inside the cluster (`infrastructure/kubernetes/namespace.yaml`) that groups SignalStack resources (`signalstack` namespace) away from Kubernetes internals (`kube-system`).
- Services in the same namespace reach each other using short DNS names like `signalstack-backend:5000` and `signalstack-mongo:27017` (resolving via CoreDNS to `<service>.signalstack.svc.cluster.local`).

### Pod
- The smallest deployable unit in Kubernetes — a wrapper around one or more tightly coupled containers sharing a single network IP, localhost interface, and mounted volumes.
- **Important rule:** Pods are **ephemeral (disposable)**. Never rely on a Pod keeping the same IP address or local container filesystem across restarts.

### Deployment, ReplicaSet, and Replicas
- A **Deployment** declares *what container image, ports, environment, probes, and replica count* you want (for example, `signalstack-frontend` wants `2` replicas).
- The Deployment manages a **ReplicaSet**, which ensures the exact requested number of healthy Pods exist at all times.
- During updates, a Deployment creates a *new* ReplicaSet alongside the old one, shifts traffic safely, and retains old ReplicaSets so rollbacks work instantly.

### Service (`ClusterIP`, Headless, and `NodePort`)
Because Pod IPs change whenever Pods restart, **Services** provide stable DNS names and load-balanced virtual IPs:
- **`ClusterIP` (`signalstack-backend`, port `5000`)**: Internal-only virtual IP reachable strictly inside the cluster. MongoDB and the Express backend are NOT exposed externally via `NodePort`.
- **Headless Service (`signalstack-mongo`, `clusterIP: None`, port `27017`)**: Required by a `StatefulSet`. Instead of load-balancing across arbitrary Pods, CoreDNS resolves `signalstack-mongo-0.signalstack-mongo.signalstack.svc.cluster.local` (and `signalstack-mongo`) directly to the stable MongoDB Pod.
- **`NodePort` (`signalstack-frontend`, port `80` -> `nodePort: 30173`)**: Opens port `30173` (within Kubernetes' allowed `30000–32767` range) on the Node so your browser can reach Nginx from outside the cluster.

### ConfigMap vs Secret
- **`ConfigMap` (`signalstack-config`, `signalstack-frontend-nginx`)**: Plain key-value configuration for non-sensitive settings (`NODE_ENV=production`, `PORT=5000`, `MONGODB_URI`, `CORS_ORIGIN`, `MONITOR_INTERVAL_MS`, and the Kubernetes Nginx reverse-proxy config). Safe to commit to Git.
- **`Secret` (`signalstack-secret`)**: Stores sensitive values (`JWT_SECRET`) injected via `secretKeyRef`.
  - **Security caveat:** Kubernetes Secrets are base64-encoded in etcd by default, *not* automatically encrypted. Never commit real Secret manifests (`infrastructure/kubernetes/secret.example.yaml` is a dummy template only). Production clusters enable etcd encryption-at-rest, strict RBAC, or external Secret stores.

### PersistentVolume (PV), PersistentVolumeClaim (PVC), and StatefulSet
- **`StatefulSet` (`signalstack-mongo`)**: Designed for stateful databases rather than stateless servers. Gives Pods deterministic names (`signalstack-mongo-0`), ordered lifecycle, and dedicated persistent storage.
- **`PersistentVolume` (PV)** vs **`PersistentVolumeClaim` (PVC)** vs **`volumeClaimTemplates`**:
  - A **PV** is the actual piece of cluster disk storage (provisioned dynamically by Minikube's `standard` storage provisioner on a `hostPath` directory).
  - A **PVC** is a storage *request* (e.g., `1Gi`, `ReadWriteOnce`). You can write a standalone `pvc.yaml` or define **`volumeClaimTemplates`** inside a `StatefulSet` so Kubernetes automatically creates and binds a dedicated PVC (`mongodb-data-signalstack-mongo-0`) mounted at `/data/db`.
  - Deleting a Pod (`kubectl delete pod signalstack-mongo-0 -n signalstack`) or even deleting the `StatefulSet` leaves the PVC and database data intact!

### Health Probes (`startupProbe`, `readinessProbe`, `livenessProbe`)
Each probe answers a distinct question:
1. **`startupProbe`** (*"Has the container finished slow cold initialization yet?"*): Protects slow startups (such as `mongo:8` initializing `/data/db` or backend waiting for MongoDB connection before `app.listen`) from being killed prematurely by `livenessProbe`.
2. **`readinessProbe`** (*"Should Services send traffic to this Pod right now?"*):
   - Backend calls `GET /api/health`. Frontend calls `GET /healthz`. MongoDB runs `mongosh --eval "db.adminCommand('ping').ok"`.
   - When readiness fails, Kubernetes removes the Pod from Service endpoints (traffic stops hitting it), **without restarting the container**.
3. **`livenessProbe`** (*"Is the container process still alive or wedged?"*): If this fails repeatedly (`failureThreshold`), `kubelet` kills and restarts the container.

### Resource Requests vs Limits
- **`requests`** (Scheduler reservation): Guaranteed minimum CPU (`m` = millicores, `1000m` = 1 core) and memory (`Mi`). `kube-scheduler` will only place a Pod on a Node that has enough unallocated capacity to satisfy its `requests`.
- **`limits`** (Runtime ceiling): Hard Linux cgroup enforcement. Exceeding CPU limits causes CPU throttling; exceeding memory limits triggers **OOMKill** (Pod terminated with `OOMKilled`).

| Workload | Replicas | CPU Request / Limit | Memory Request / Limit |
| :--- | :--- | :--- | :--- |
| `signalstack-mongo` (`StatefulSet`) | 1 | `100m` / `500m` | `256Mi` / `512Mi` |
| `signalstack-backend` (`Deployment`) | **1 (strict max)** | `100m` / `500m` | `192Mi` / `384Mi` |
| `signalstack-frontend` (`Deployment`) | 2 (scalable) | `25m` / `150m` each | `48Mi` / `128Mi` each |
| **Total Baseline Footprint** | **4 Pods** | **250m req** / 1300m lim | **544Mi req** / 1152Mi lim |

### Rolling Updates, Rollbacks, and Scaling
- **Rolling Update:** Replace Pods incrementally when the container image or ConfigMap template changes.
  - `signalstack-frontend` (`replicas: 2`) uses `maxSurge: 1, maxUnavailable: 0` for zero-downtime replacement.
  - `signalstack-backend` (`replicas: 1`) uses `maxSurge: 0, maxUnavailable: 1` (terminates the existing backend Pod gracefully on `SIGTERM` *before* launching the new one so two schedulers never overlap!).
- **Rollback (`kubectl rollout undo`):** Reverts immediately to the previous ReplicaSet template revision.
- **Scaling (`kubectl scale`):** Safe for stateless `signalstack-frontend`, **unsafe for `signalstack-backend`** in the current architecture.

---

## 3. Architecture & Request Flow on Minikube

```text
Browser (e.g. http://localhost:5173 via port-forward or minikube service NodePort :30173)
   │
   ▼  HTTP / WebSocket (/ , /api/... , /socket.io/...)
Service: signalstack-frontend (NodePort 30173 -> Port 80)
   │  Load-balances across ready Pods
   ▼
Pods: signalstack-frontend-xxxxx (x2, nginx:1.27-alpine + Nginx ConfigMap)
   ├─ Static UI & SPA routes (`/`, `/login`, `/dashboard`, `/projects/:id`) -> served directly by Nginx
   └─ Proxied `/api/` & `/socket.io/` (WebSocket Upgrade headers)
         │
         ▼  Internal Kubernetes DNS: http://signalstack-backend:5000
Service: signalstack-backend (ClusterIP :5000, internal only)
         │
         ▼
Pod: signalstack-backend-xxxxx (replicas: 1, Node.js Express 5 + Socket.IO + Scheduler)
         │
         ▼  MONGODB_URI=mongodb://signalstack-mongo:27017/signalstack
Service: signalstack-mongo (Headless ClusterIP: None, internal only)
         │
         ▼
Pod: signalstack-mongo-0 (StatefulSet, mongo:8)
         │
         ▼  Mounted at /data/db
PVC: mongodb-data-signalstack-mongo-0 (1Gi ReadWriteOnce) ──▶ PV (hostPath on Minikube node)
```

### Why Nginx Reverse-Proxies `/api/` and `/socket.io/`
1. Browser JavaScript is built with `--build-arg VITE_API_BASE_URL=/` and `--build-arg VITE_SOCKET_URL=/`.
   - Axios calls relative `/api/...`.
   - Socket.IO resolves `'/'` to `window.location.origin` (the browser's actual Minikube URL), never a cluster-internal hostname like `http://signalstack-backend:5000`.
2. Nginx inside the frontend Pod forwards `/api/` and `/socket.io/` (preserving `Upgrade`, `Connection "upgrade"`, and `Origin`) across internal Kubernetes DNS to `ClusterIP` `signalstack-backend:5000`.
3. Result: **Only the frontend `NodePort` is exposed**, while backend and MongoDB stay strictly internal inside the cluster.

> [!IMPORTANT]
> **Why `signalstack-backend` MUST stay at `replicas: 1`:**
> `backend/src/services/monitoringScheduler.js` runs an in-process timer loop with an in-memory overlap guard (`isRunning`). Scaling the backend horizontally without first adding distributed leader election / job queues (e.g. Redis + BullMQ) and a Redis Socket.IO adapter would cause every replica to run duplicate website checks and fragment WebSocket connections.

> [!NOTE]
> **Local Minikube MongoDB simplification:**
> Just like Batch 6 Docker Compose, MongoDB runs inside the isolated cluster Service network without database password auth so learners can inspect data easily and avoid init-secret mismatch issues across PVC restarts. Production clusters enable MongoDB SCRAM-SHA-256 auth, TLS, and Kubernetes `NetworkPolicy` isolation.

---

## 4. What Happens During Real Failure & Lifecycle Events

| Scenario | Kubernetes Behavior | Effect on SignalStack Users |
| :--- | :--- | :--- |
| **Frontend Pod killed** (`kubectl delete pod`) | ReplicaSet immediately creates a replacement frontend Pod; readiness removes the dead Pod from `signalstack-frontend` endpoints | Remaining replica serves requests seamlessly with zero downtime |
| **MongoDB Pod killed / restarted** (`kubectl delete pod signalstack-mongo-0`) | StatefulSet recreates `signalstack-mongo-0` and re-attaches `mongodb-data-signalstack-mongo-0` PVC (`/data/db`) | Temporary DB reconnect error while Mongo boots; all users, projects, checks, and incidents remain intact |
| **Backend readiness fails** | Pod stays running (not restarted unless liveness also fails), but `signalstack-backend` Service stops sending API/Socket traffic to it | Traffic pauses cleanly instead of hitting a half-ready backend |
| **Backend liveness fails repeatedly** | `kubelet` terminates container (`SIGTERM` -> graceful shutdown up to `terminationGracePeriodSeconds: 30`), restarts container in same Pod, increments `RESTARTS` | Brief restart; scheduler resumes after Express connects to MongoDB |
| **Minikube cluster stopped & restarted** | `minikube stop` shuts down containers cleanly; `minikube start` resumes the cluster and re-binds PVs/PVCs (Pod IPs change, Service DNS stays stable) | Deployed manifests and MongoDB `/data/db` data survive intact |

---

## 5. Folder Structure

```text
infrastructure/kubernetes/
├── namespace.yaml                 # `signalstack` namespace
├── configmap.yaml                 # Non-secret backend env (`CORS_ORIGIN`, `MONGODB_URI`, etc.)
├── secret.example.yaml            # Template showing Secret shape (NEVER commit real secrets)
├── kustomization.yaml             # Ordered resource bundle (excludes secret.example.yaml)
├── mongodb/
│   ├── service.yaml               # Internal headless Service (`signalstack-mongo:27017`)
│   └── statefulset.yaml           # `mongo:8` StatefulSet + 1Gi `volumeClaimTemplates` PVC
├── backend/
│   ├── service.yaml               # Internal ClusterIP Service (`signalstack-backend:5000`)
│   └── deployment.yaml            # Node backend Deployment (`replicas: 1`, `/api/health` probes)
├── frontend/
│   ├── nginx-configmap.yaml       # K8s Nginx reverse proxy (`/api/`, `/socket.io/`, `/healthz`, SPA)
│   ├── service.yaml               # External NodePort Service (`signalstack-frontend:30173`)
│   └── deployment.yaml            # Nginx frontend Deployment (`replicas: 2`, `/healthz` probes)
└── scripts/
    ├── build-images.ps1           # Builds backend/frontend `:k8s` images & loads into Minikube
    ├── deploy.ps1                 # Validates cluster & secret, runs `kubectl apply -k`, waits
    ├── status.ps1                 # Shows pods, deployments, services, PVCs, events
    └── delete.ps1                 # Deletes workloads safely (keeps PVCs unless `-IncludeStorage`)
```

---

## 6. Minikube Local Workflow (Step-by-Step)

### Prerequisites on Windows
- **Docker Desktop** running (verify `docker info`).
- **`kubectl`** installed (verify `kubectl version --client`).
- **Minikube** installed (`winget install Kubernetes.minikube` or official binary, verify `minikube version`).
- **Laptop RAM tip (16 GB hosts):** If your Batch 6 Docker Compose stack is currently running (`docker compose ps`), stop it first (`docker compose down`) before starting Minikube so WSL2 has plenty of free RAM.

### 1) Start Minikube with laptop-friendly resources
```powershell
minikube start --driver=docker --cpus=2 --memory=2560mb
minikube status
kubectl get nodes
```

### 2) Build local images & load into Minikube (no Docker Hub required)
Using explicit non-`:latest` tags (`:k8s`) with `imagePullPolicy: IfNotPresent` ensures Kubernetes uses the image loaded inside Minikube instead of attempting a remote Docker Hub pull (`ErrImagePull` / `ImagePullBackOff` trap!).

```powershell
# Automated helper script:
.\infrastructure\kubernetes\scripts\build-images.ps1

# Or manual commands:
docker build -t signalstack-backend:k8s ./backend
docker build --build-arg VITE_API_BASE_URL=/ --build-arg VITE_SOCKET_URL=/ -t signalstack-frontend:k8s ./frontend
minikube image load signalstack-backend:k8s
minikube image load signalstack-frontend:k8s
minikube image load mongo:8
minikube image ls | Select-String signalstack
```

*(Alternative workflow: running `minikube docker-env | Invoke-Expression` points your current terminal's Docker CLI straight at Minikube's internal daemon so images built with `docker build` live directly inside Minikube without `minikube image load`. Note that `minikube image load` is clearer across multiple PowerShell windows on Windows.)*

### 3) Create the Secret safely (never committed to Git)
```powershell
kubectl apply -f infrastructure/kubernetes/namespace.yaml

# Generate a random 64-char hex secret in PowerShell:
$jwt = -join ((1..32) | ForEach-Object { "{0:x2}" -f (Get-Random -Maximum 256) })
kubectl create secret generic signalstack-secret -n signalstack --from-literal=JWT_SECRET=$jwt
```

### 4) Deploy all Kubernetes manifests
```powershell
# Automated helper script:
.\infrastructure\kubernetes\scripts\deploy.ps1

# Or manual commands:
kubectl apply -k infrastructure/kubernetes
kubectl rollout status statefulset/signalstack-mongo -n signalstack
kubectl rollout status deployment/signalstack-backend -n signalstack
kubectl rollout status deployment/signalstack-frontend -n signalstack
```

### 5) Access SignalStack in your browser (Docker driver on Windows)
```powershell
# Recommended Option A (fixed localhost port that matches default CORS_ORIGIN immediately):
kubectl port-forward -n signalstack svc/signalstack-frontend 5173:80
# Open http://localhost:5173

# Option B (Minikube NodePort tunnel — prints a http://127.0.0.1:<random-port> URL):
minikube service signalstack-frontend -n signalstack --url
# IMPORTANT: On Windows Docker driver, Minikube assigns an ephemeral localhost port.
# If CORS rejects requests from that ephemeral port, add that exact origin (e.g. http://127.0.0.1:54321)
# to CORS_ORIGIN in infrastructure/kubernetes/configmap.yaml, apply, and restart backend:
#   kubectl apply -f infrastructure/kubernetes/configmap.yaml
#   kubectl rollout restart deployment/signalstack-backend -n signalstack
```

---

## 7. Essential `minikube` & `kubectl` Operations Reference

### Cluster Lifecycle
```powershell
minikube start --driver=docker --cpus=2 --memory=2560mb
minikube status
minikube stop                    # Pauses VM/container while keeping deployments & PVCs
minikube delete                  # Destroys entire local cluster & data (careful!)
minikube dashboard               # Opens Kubernetes Web UI
```

### Inspection & Debugging
```powershell
kubectl get all,pvc,configmap,secret -n signalstack
kubectl get pods -n signalstack -o wide
kubectl describe pod <pod-name> -n signalstack
kubectl describe service signalstack-backend -n signalstack
kubectl get events -n signalstack --sort-by=.lastTimestamp

# Logs & interactive shell debugging
kubectl logs -n signalstack deployment/signalstack-backend -f
kubectl logs -n signalstack statefulset/signalstack-mongo --tail=50
kubectl exec -it -n signalstack statefulset/signalstack-mongo -- mongosh --quiet --eval "db.adminCommand('ping')"
kubectl exec -it -n signalstack deployment/signalstack-backend -- sh
```

### Scaling (Frontend only!) & Storage Persistence Testing
```powershell
# Scale stateless Nginx frontend safely
kubectl scale deployment/signalstack-frontend -n signalstack --replicas=3
kubectl get pods -n signalstack -l app.kubernetes.io/name=frontend
kubectl scale deployment/signalstack-frontend -n signalstack --replicas=2

# Verify MongoDB data survives Pod deletion
kubectl get pv,pvc -n signalstack
kubectl delete pod signalstack-mongo-0 -n signalstack
kubectl rollout status statefulset/signalstack-mongo -n signalstack
```

### Rolling Update & Rollback Exercise
```powershell
# Build v2 image and load into Minikube
.\infrastructure\kubernetes\scripts\build-images.ps1 -Tag v2

# Trigger rolling update
kubectl set image deployment/signalstack-frontend frontend=signalstack-frontend:v2 -n signalstack
kubectl rollout status deployment/signalstack-frontend -n signalstack
kubectl rollout history deployment/signalstack-frontend -n signalstack

# Roll back if needed
kubectl rollout undo deployment/signalstack-frontend -n signalstack
```

### Safe Cleanup
```powershell
# Deletes Deployments, StatefulSet, Services, and ConfigMaps while KEEPING MongoDB PVC data:
.\infrastructure\kubernetes\scripts\delete.ps1

# Permanently wipes PVCs, Secrets, and Namespace too (prompts for DELETE confirmation):
.\infrastructure\kubernetes\scripts\delete.ps1 -IncludeStorage
```
