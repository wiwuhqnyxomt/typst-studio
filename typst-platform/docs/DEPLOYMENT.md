# Server & Production Setup Guide

Typst Platform supports two deployment architectures depending on your scale:

| Deployment Mode | Backend | Database | Cache / PubSub | Best For |
|---|---|---|---|---|
| **Single-Node (Docker / systemd)** | `packages/backend` (Bun) | SQLite (WAL) | In-memory | 1–10k concurrent sessions on a single VM |
| **Multi-Replica (Bun + Compose / K8s)** | `packages/backend` (Bun) | SQLite + PostgreSQL 17 (`DATABASE_URL`) | Redis 7 Yjs Pub/Sub (`REDIS_URL`) | Horizontal scaling of the Bun backend (2–16+ replicas) |
| **Multi-Replica (Rust + Compose / K8s)** | `packages/backend-rs` (Rust `axum`) | PostgreSQL 17 (or SQLite) | Redis 7 | Rust backend with HPA & Prometheus |

> **Important (`SharedArrayBuffer` requirement):**  
> `typst-fleet` uses `SharedArrayBuffer` and WebAssembly threads. Your HTTP server / reverse proxy **must** send:
> - `Cross-Origin-Opener-Policy: same-origin`
> - `Cross-Origin-Embedder-Policy: require-corp`
>
> Both `packages/backend` and `deploy/Caddyfile` already configure these headers.

---

## 1. Environment Configuration (`deploy/.env`)

Copy `deploy/.env.example` to `deploy/.env` and customize:

### Core Server & Origin
- `PORT=8070` — Backend listen port (Caddy proxies to this).
- `APP_ORIGIN=https://typst.example.com` — External origin (no trailing slash); used for CORS, cookie scope, and origin checks.
- `PUBLIC_URL=https://typst.example.com` — Base URL used in confirmation/reset/invite emails.
- `FRONTEND_DIST` — Path to built frontend (`packages/frontend/dist`).

### Authentication, Cookies & Email
- `AUTH_SECRET` — Random 32+ byte hex secret (`openssl rand -hex 32`). Rotating this invalidates all active sessions.
- `AUTH_SECURE_COOKIES=on` — Keep `on` behind HTTPS (`Caddyfile`); set `off` only for plain-HTTP local/LAN testing.
- `AUTH_SMTP_URL=smtp://user:pass@smtp.provider.com:587` — SMTP URL for account confirmation, password resets, and team/project invitations. If omitted, verification links are printed to the server log.
- `AUTH_CORS_ORIGINS` — Optional comma-separated extra origins allowed for credentialed requests.
- `AUTH_EXPOSE_TOKENS=off` — Keep `off` in production (`on` echoes tokens in API responses for tests only).

### Storage & Durability
- `TYPST_DATA_DIR` — Root directory for project files and Yjs logs (default: `./data`).
- `AUTH_DB` — SQLite database path for the Bun backend (e.g. `/data/typst.db`).
- `DATABASE_URL` — Optional PostgreSQL URL (`postgres://user:pass@host:5432/db`) checked at startup and by `/health` and `/ready`.
- `REDIS_URL` — Optional Redis URL (`redis://host:6379`) enabling cross-replica Yjs `TextUpdate` pub/sub (`typst:yjs`).
- `POD_NAME` — Optional replica identifier (auto-populated in Kubernetes) used to avoid echoing Redis updates back to the originating pod.
- `EDITOR_IDLE_MS=600000` / `EDITOR_HISTORY_IDLE_MS=600000` — Idle eviction timeouts for in-memory Yjs documents.
- `EDITOR_HISTORY_FSYNC=off` — Set `on` to fsync every history append (trades throughput for power-loss durability).

### Capacity & Backpressure Limits (Bun Backend)
- `MAX_SESSIONS=50000` — Maximum open WebSocket editor sessions.
- `SESSIONS_PER_USER=32` — Maximum concurrent sessions per user.
- `MAX_INFLIGHT=1024` — Maximum concurrent HTTP requests.
- `MAX_LAG_MS=250` — Event-loop lag threshold before returning `503` (keeps `/health` responsive).
- `MAX_UNSENT_BYTES=8388608` — Per-socket send buffer cap before closing stalled clients (`1008`).

---

## 2. Option A: Single-Node Docker Compose (Bun + SQLite + Caddy)

This uses [`deploy/docker-compose.yml`](../deploy/docker-compose.yml) and [`deploy/Caddyfile`](../deploy/Caddyfile) with automatic HTTPS via Caddy:

```sh
cd typst-platform
cp deploy/.env.example deploy/.env
# Edit deploy/.env: set APP_ORIGIN, PUBLIC_URL, AUTH_SECRET, AUTH_SMTP_URL

docker compose -f deploy/docker-compose.yml up -d --build
```

- Persistent data is stored in the `typst-data` volume (`/data/typst.db`, `/data/auth`, `/data/editor`).
- To cap memory on a small VM:
  ```sh
  MEMORY_LIMIT=900M docker compose -f deploy/docker-compose.yml up -d --build
  ```
- Health check endpoint: `GET /health`.

### Bare-Metal `systemd` + Backups

For non-container Linux VMs:
- Service unit: [`deploy/typst-platform.service`](../deploy/typst-platform.service) (or templated `deploy/typst-platform@.service`)
- Backups & restore: [`deploy/backup.sh`](../deploy/backup.sh) and [`deploy/restore.sh`](../deploy/restore.sh)

---

## 2b. Bun Backend + PostgreSQL + Redis (`deploy/docker-compose.postgres.yml`)

To run the Bun backend with PostgreSQL 17 and Redis 7 (for cross-replica Yjs updates):

```bash
cd typst-platform
POSTGRES_PASSWORD=change-me docker compose -f deploy/docker-compose.postgres.yml up -d --build
```

Verify `/ready` and `/health` report `"postgres": "ok"` and `"redis": "ok"` under `cluster`.

---

## 3. Option B: Rust Backend (`backend-rs`) + PostgreSQL + Redis

For multi-replica deployments, `packages/backend-rs` uses **PostgreSQL 17** for relational data and **Redis 7** for cross-replica state/pub-sub.

### Local / Single-Host via Docker Compose

Uses [`packages/backend-rs/compose.yaml`](../packages/backend-rs/compose.yaml):

```sh
cd typst-platform/packages/backend-rs
export POSTGRES_PASSWORD=$(openssl rand -hex 24)
export AUTH_SECRET=$(openssl rand -hex 32)
export APP_ORIGIN=https://typst.example.com

docker compose up -d --build
```

Optional Prometheus metrics (`:9090`):

```sh
docker compose --profile observability up -d
```

### Database Migrations

SQL migrations live under `packages/backend-rs/migrations/`:
- `migrations/postgres/001_init.sql` (PostgreSQL)
- `migrations/sqlite/001_init.sql` (SQLite)

### Configuration Variables (`backend-rs`)
- `DATABASE_URL=postgres://typst:<password>@postgres:5432/typst`
- `REDIS_URL=redis://redis:6379`
- `HOST=0.0.0.0`
- `PORT=8070`
- `NODE_ENV=production`
- `EDITOR_LAZY_PROJECTS=auto`
- `TYPST_DATA_DIR=/data`

---

## 4. Kubernetes

### Bun Backend (`deploy/k8s/deployment.yaml`)

[`deploy/k8s/deployment.yaml`](../deploy/k8s/deployment.yaml) defines:
- `Deployment` (`typst-backend`, 2 initial replicas, `/health` liveness & `/ready` readiness probes, `POD_NAME` Downward API)
- `PersistentVolumeClaim` (`typst-data-pvc`, `ReadWriteMany`)
- `Service` (`typst-backend`, port `80 -> 8070`)
- `Ingress` (WebSocket timeouts + `Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy` headers)
- `HorizontalPodAutoscaler` (scales 2–16 replicas at 70% CPU utilization)

Create the required secret and apply:

```bash
kubectl create secret generic typst-secrets \
  --from-literal=database-url="postgres://typst:secret@postgres:5432/typst" \
  --from-literal=redis-url="redis://redis:6379" \
  --from-literal=auth-secret="$(openssl rand -hex 32)"

kubectl apply -f deploy/k8s/deployment.yaml
```

### Rust Backend (`packages/backend-rs/deploy/k8s/deployment.yaml`)

[`packages/backend-rs/deploy/k8s/deployment.yaml`](../packages/backend-rs/deploy/k8s/deployment.yaml) defines:
- `Deployment` (`typst-backend-rs`, 2 initial replicas, `/health` liveness & readiness probes, Prometheus scrape annotations on `/metrics` port `8070`)
- `Service` (`typst-backend-rs`, port `80 -> 8070`)
- `HorizontalPodAutoscaler` (`2` to `16` replicas at `70%` CPU utilization)

### Deploy Steps

1. Create the required `typst-secrets` Secret in your namespace:
   ```sh
   kubectl create secret generic typst-secrets \
     --from-literal=database-url="postgres://typst:<password>@<pg-host>:5432/typst" \
     --from-literal=redis-url="redis://<redis-host>:6379" \
     --from-literal=auth-secret="$(openssl rand -hex 32)"
   ```
2. Update the container `image:` in `packages/backend-rs/deploy/k8s/deployment.yaml` to your registry image.
3. Apply the manifest:
   ```sh
   kubectl apply -f packages/backend-rs/deploy/k8s/deployment.yaml
   ```
4. Expose via an Ingress/Gateway with WebSocket upgrade support and `COOP`/`COEP` headers (`same-origin` / `require-corp`), and mount shared storage (e.g. RWX PVC) at `/data` if storing project blobs on disk across replicas.
