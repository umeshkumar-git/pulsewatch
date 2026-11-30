# PulseWatch CI/CD Guide

This document describes the GitHub Actions CI and deployment-preparation workflows for PulseWatch.

## 1. CI Workflow Triggers

[ci.yml](../.github/workflows/ci.yml) runs on:

- **Push to `main`**
- **Pull requests targeting `main`**
- **Manual dispatch (`workflow_dispatch`)**

Concurrency is grouped by `${{ github.workflow }}-${{ github.ref }}` with `cancel-in-progress: true` so superseded commits on a branch or PR cancel older runs automatically.

## 2. Job Responsibilities

The CI workflow defines three jobs using Node.js 22 on `ubuntu-latest` with `npm ci` and `package-lock.json` caching:

1. **`api` (`API Checks`)**
   - Starts PostgreSQL 17 (`postgres:17-alpine`) and Redis 7 (`redis:7-alpine`) service containers.
   - Builds `@pulsewatch/shared` and generates the Prisma client.
   - Runs API TypeScript type checking (`npm run typecheck --workspace=@pulsewatch/api`).
   - Runs API unit tests (`npm test --workspace=@pulsewatch/api`).
   - Creates a CI-only `apps/api/.env.test` file, applies Prisma migrations (`prisma migrate deploy` with `NODE_ENV=test`), and runs PostgreSQL integration tests (`npm run test:integration --workspace=@pulsewatch/api`) and Redis integration tests (`npm run test:redis --workspace=@pulsewatch/api`).
   - Builds the API production output (`npm run build --workspace=@pulsewatch/api`).
2. **`web` (`Frontend Checks`)**
   - Builds `@pulsewatch/shared`.
   - Runs frontend ESLint (`npm run lint --workspace=@pulsewatch/web`).
   - Runs frontend TypeScript type checking (`npm run typecheck --workspace=@pulsewatch/web`).
   - Runs frontend Vitest tests (`npm test --workspace=@pulsewatch/web`).
   - Builds the production Next.js output (`npm run build --workspace=@pulsewatch/web` with `NEXT_PUBLIC_API_URL=http://localhost:5000`).
3. **`docker` (`Docker Image Builds`)**
   - Depends on `api` and `web` (`needs: [api, web]`).
   - Uses Docker Buildx to validate `Dockerfile.api` and `Dockerfile.web` without pushing to any registry (`push: false`).
   - Building `Dockerfile.api` validates the shared runtime image used by the API server, `monitor-worker`, `notification-worker`, and `migrate` container.

## 3. PostgreSQL & Redis Test Services

- **PostgreSQL 17 (`postgres:17-alpine`)**:
  - Database: `pulsewatch_test` (enforced by `apps/api/src/config/env.ts` and `apps/api/tests/integration/setup.ts`).
  - Port: `5432:5432` on the runner.
  - Health check: `pg_isready -U pulsewatch_ci -d pulsewatch_test`.
- **Redis 7 (`redis:7-alpine`)**:
  - Port: `6379:6379` on the runner.
  - Health check: `redis-cli ping`.
- **Why CI generates `apps/api/.env.test`**:
  - `apps/api/tests/integration/setup.ts` loads `apps/api/.env.test` with `override: true`, and `apps/api/prisma.config.ts` loads `.env.test` when `NODE_ENV=test`. Because `.env.*` files are gitignored, the `api` job writes a CI-only `apps/api/.env.test` before running `prisma migrate deploy` and integration tests.

## 4. Running Equivalent Checks Locally

Ensure local PostgreSQL (`pulsewatch_test`) and Redis (`127.0.0.1:6379`) are running, and `apps/api/.env.test` is configured:

```bash
npm ci
npm run build --workspace=@pulsewatch/shared
npm exec --workspace=@pulsewatch/api -- prisma generate

# API checks
npm run typecheck --workspace=@pulsewatch/api
npm test --workspace=@pulsewatch/api
NODE_ENV=test npm exec --workspace=@pulsewatch/api -- prisma migrate deploy
npm run test:integration --workspace=@pulsewatch/api
npm run test:redis --workspace=@pulsewatch/api
npm run build --workspace=@pulsewatch/api

# Frontend checks
npm run lint --workspace=@pulsewatch/web
npm run typecheck --workspace=@pulsewatch/web
npm test --workspace=@pulsewatch/web
NEXT_PUBLIC_API_URL=http://localhost:5000 npm run build --workspace=@pulsewatch/web

# Docker build validation
docker compose --env-file .env.example build
```

## 5. Inspecting Failed GitHub Actions Runs

1. Open the **Actions** tab in `github.com/umeshkumar-git/pulsewatch`.
2. Select the failed workflow run and click the failing job (`API Checks`, `Frontend Checks`, or `Docker Image Builds`).
3. Expand the failed step to inspect the test, lint, typecheck, migration, or Docker build error output.

## 6. Deployment Preparation Workflow & Future Setup

[deploy.yml](../.github/workflows/deploy.yml) is a manual (`workflow_dispatch`) deployment-readiness check only:

- It accepts `environment` (`staging` | `production`) and `confirm` (`boolean`).
- It verifies that `Dockerfile.api`, `Dockerfile.web`, `docker-compose.yml`, and `apps/api/prisma.config.ts` exist.
- **Limitation:** No cloud provider, container registry, or deployment credentials are configured yet; the workflow explicitly reports that no live deployment was performed.
- **Future setup:** Configure GitHub Environments (`staging`, `production`) with required secrets/OIDC roles, add registry login and image push steps, run `prisma migrate deploy` against the target database, and trigger rolling updates for `api`, `monitor-worker`, `notification-worker`, and `web`.

## 7. Recommended GitHub Branch Protection Settings (`main`)

Branch protection is not configured automatically by workflow files and must be enabled in GitHub **Settings → Branches → Branch protection rules** for `main`:

- **Require a pull request before merging** (with at least 1 approving review where applicable).
- **Require status checks to pass before merging** and **Require branches to be up to date before merging**.
  Select these exact status check names from `ci.yml`:
  - `API Checks`
  - `Frontend Checks`
  - `Docker Image Builds`
- **Do not allow bypassing the above settings** (recommended for production repositories).
- **Block force pushes** (keep *Allow force pushes* disabled).
- **Restrict deletions** (keep *Allow deletions* disabled).
