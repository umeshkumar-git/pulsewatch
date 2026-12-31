# PulseWatch Docker Deployment Guide

This guide covers building, running, verifying, and maintaining the containerized PulseWatch stack using Docker Compose.

## 1. Prerequisites

- Docker Engine 24+ and Docker Compose v2 (`docker compose version`)
- `openssl` (for generating cryptographic secrets)

## 2. Architecture Overview

The Compose stack in `docker-compose.yml` runs seven services across two networks:

- `postgres` (`postgres:17-alpine`): Persistent PostgreSQL 17 database (`postgres_data` volume). Host port `5432` is bound to `127.0.0.1` only.
- `redis` (`redis:7-alpine`): Persistent Redis 7 with append-only persistence (`redis_data` volume). Host port `6379` is bound to `127.0.0.1` only.
- `migrate` (`Dockerfile.api`): One-shot container that waits for `postgres` to be healthy and executes `npx prisma migrate deploy` from `/app/apps/api`.
- `api` (`Dockerfile.api`): Express 5 API server (`node dist/server.js`) bound to `0.0.0.0:5000`. Starts only after `postgres` and `redis` are healthy and `migrate` succeeds.
- `monitor-worker` (`Dockerfile.api`): BullMQ monitoring worker (`node dist/workers/monitor.worker.js`). Starts after `migrate` succeeds; internal network only.
- `notification-worker` (`Dockerfile.api`): BullMQ email notification worker (`node dist/workers/notification.worker.js`). Starts after `migrate` succeeds; internal network only.
- `web` (`Dockerfile.web`): Next.js 16 standalone production server (`node apps/web/server.js`) on port `3000`. Starts after `api` is healthy.

## 3. Environment Setup

Copy `.env.example` to `.env` at the repository root and replace all placeholder secrets:

```bash
cp .env.example .env
```

Generate three independent secrets:

```bash
openssl rand -base64 48
openssl rand -hex 32
openssl rand -hex 32
```

Use the generated values for:

- `POSTGRES_PASSWORD`
- `ACCESS_TOKEN_SECRET`
- `METRICS_ACCESS_TOKEN`

Both application secrets must contain at least 32 characters. Never commit `.env` to version control.

### Local Docker vs. Public Production Deployment

- **Local Docker:**
  - `WEB_URL=http://localhost:3000`
  - `NEXT_PUBLIC_API_URL=http://localhost:5001`
- **Public Production:**
  - `WEB_URL=https://status.yourdomain.com`
  - `NEXT_PUBLIC_API_URL=https://api.yourdomain.com`
  - Place a TLS-terminating reverse proxy (e.g., Caddy, Nginx, or a cloud load balancer) in front of `web` (port 3000) and `api` (port 5000).
  - Note that `NEXT_PUBLIC_API_URL` is embedded into the Next.js client bundle at **build time** (`args.NEXT_PUBLIC_API_URL` in `docker-compose.yml`). Whenever you change `NEXT_PUBLIC_API_URL`, rebuild the `web` image:
    ```bash
    docker compose build web
    ```
  - Never set `NEXT_PUBLIC_API_URL` to `http://api:5000`, because user browsers cannot resolve internal Docker service DNS names.

### SMTP Configuration

`notification-worker` attempts `verifyEmailConnection()` on startup. If `SMTP_HOST`, `SMTP_USER`, or `SMTP_PASS` are empty or unreachable, the worker logs `[Email Worker] SMTP unavailable; starting worker anyway` and continues processing other startup tasks. Configure valid SMTP credentials in `.env` for live email delivery.

## 4. Starting, Inspecting, and Stopping

Start the full stack in detached mode (builds images if needed, runs `migrate`, then starts `api`, workers, and `web`):

```bash
docker compose up -d --build
```

Check container status and health checks:

```bash
docker compose ps
```

View logs for individual services:

```bash
docker compose logs -f migrate
docker compose logs -f api
docker compose logs -f monitor-worker
docker compose logs -f notification-worker
docker compose logs -f web
```

Verify worker readiness: `monitor-worker` and `notification-worker` do not expose HTTP ports; confirm readiness via logs (`[Monitor Worker] Ready`, `[Email Worker] Ready`) and queue processing.

Stop containers **without** deleting persistent data:

```bash
docker compose down
```

Restart application services after configuration changes:

```bash
docker compose up -d
```

Rebuild images from scratch:

```bash
docker compose build --no-cache
docker compose up -d
```

## 5. Verification Commands

API health endpoint:

```bash
curl -fsS http://localhost:5001/api/v1/health
```

Frontend HTTP response:

```bash
curl -fsSI http://localhost:3000/
```

## 6. Persistence, Backup, and Restore

Named volumes `postgres_data` and `redis_data` persist data across container restarts and `docker compose down`. Avoid `docker compose down -v` in production, as `-v` deletes named volumes.

### Verify Persistence Across Container Restarts

```bash
docker compose restart postgres
docker compose restart redis
docker compose restart api monitor-worker notification-worker
```

### PostgreSQL Backup & Restore

Backup using the configured database user and database:

```bash
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > pulsewatch_backup.sql
```

Restore:

```bash
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < pulsewatch_backup.sql
```

Ensure the target database exists and take a backup before restoring. Restore operations can overwrite existing database state.

## 7. Security Considerations

- `METRICS_ACCESS_TOKEN` protects the internal operational metrics endpoint. Use a unique secret of at least 32 characters and never expose it to browser clients.
- PostgreSQL and Redis host ports are bound to loopback addresses and should not be exposed publicly without an explicit security requirement.
- `NEXT_PUBLIC_API_URL` is embedded into the frontend bundle at build time. Rebuild the web image after changing it.
- Both `Dockerfile.api` and `Dockerfile.web` run as non-root users (`pulsewatch` and `nextjs`).
- `.dockerignore` excludes `.env`, `.env.*` (except `.env.example`), `node_modules`, test suites, and build artifacts so secrets are never baked into images.
- `postgres`, `redis`, `monitor-worker`, and `notification-worker` use the `pulsewatch-internal` network. PostgreSQL and Redis ports are published only on host loopback addresses; workers expose no host ports.
- Application containers use `no-new-privileges:true`.
- Keep `POSTGRES_PASSWORD`, `ACCESS_TOKEN_SECRET`, and `METRICS_ACCESS_TOKEN` unique per environment. Rotate them if exposed and update dependent services and GitHub Actions secrets accordingly.
