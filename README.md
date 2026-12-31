# PulseWatch

### Open-Source Website & API Monitoring Platform

**Monitor availability. Detect incidents. Understand reliability.**

PulseWatch is a full-stack website and API monitoring platform designed to track service availability, detect downtime, manage incidents, and provide clear reliability insights through a centralized dashboard and public status pages.

Built with a modern TypeScript-based architecture, PulseWatch combines a Next.js frontend, Express API, PostgreSQL database, Redis-backed background processing, and automated monitoring workflows.

---

## Overview

PulseWatch helps developers and teams monitor websites and APIs from a centralized dashboard.

It provides uptime monitoring, incident tracking, performance analytics, notification processing, and public status pages.

The platform is organized as a monorepo containing the web application, backend API, and shared packages.

## Key Features

### Monitoring

- Create and manage website and API monitors.
- Track service availability and response times.
- Monitor checks using background processing.
- Pause and resume individual monitors.
- View uptime history and monitoring statistics.

### Incident Management

- Detect and manage service incidents.
- Track incident status and history.
- Associate incidents with monitored services.
- Review incident information through the dashboard.

### Analytics & Dashboard

- Centralized monitoring dashboard.
- Uptime and availability statistics.
- Response-time analytics and historical insights.
- Internal operational metrics for API diagnostics.

### Notifications

- Email notification processing through SMTP.
- Redis and BullMQ-backed notification workers.
- Scheduled notification processing.
- Recovery handling for stale notification jobs.

### Public Status Pages

- Create public status pages.
- Associate monitors with status pages.
- Share service availability information through public URLs.

### Security & Reliability

- JWT-based authentication.
- Password hashing with Argon2.
- Request validation using Zod.
- Security headers with Helmet.
- Configured CORS policies.
- Rate limiting for sensitive endpoints.
- Protected internal metrics endpoint.
- Database and Redis health checks.
- Bounded monitor execution and graceful worker shutdown.

---

## Technology Stack

| Layer              | Technologies                     |
| ------------------ | -------------------------------- |
| Frontend           | Next.js 16, React 19, TypeScript |
| Styling            | Tailwind CSS                     |
| Backend            | Node.js, Express 5, TypeScript   |
| Database           | PostgreSQL 17                    |
| ORM                | Prisma 7                         |
| Queue & Cache      | Redis, BullMQ                    |
| Authentication     | JWT, Argon2                      |
| Validation         | Zod                              |
| Email              | Nodemailer, SMTP                 |
| Charts             | Recharts                         |
| Testing            | Vitest                           |
| Containerization   | Docker, Docker Compose           |
| CI/CD              | GitHub Actions                   |
| Package Management | npm Workspaces                   |

---

## Architecture

PulseWatch uses a modular architecture with separate frontend, API, database, and background-processing components.

```mermaid
flowchart TB
    User["Users / Browsers"]
    Web["Next.js Web Application"]
    API["Express API"]
    DB[("PostgreSQL")]
    Redis[("Redis")]
    Monitor["Monitoring Worker"]
    Notify["Notification Worker"]
    SMTP["SMTP Email Provider"]
    Actions["GitHub Actions Scheduled Runners"]
    MonitorRunner["Scheduled Monitor Runner"]
    NotificationRunner["Scheduled Notification Runner"]

    User --> Web
    Web --> API
    API --> DB
    API --> Redis
    Redis --> Monitor
    Redis --> Notify
    Monitor --> DB
    Notify --> DB
    Notify --> SMTP
    Actions --> MonitorRunner
    Actions --> NotificationRunner
    MonitorRunner --> DB
    NotificationRunner --> DB
```

### Main Components

- **Web application:** Provides the user dashboard, monitor management, incident views, analytics, and public status pages.
- **API:** Handles authentication, monitor management, incidents, status pages, and internal metrics.
- **PostgreSQL:** Stores application data, monitor configurations, incidents, and related records.
- **Redis:** Supports queue-based background processing.
- **Monitoring worker:** Processes monitoring jobs through BullMQ.
- **Notification worker:** Processes email notification jobs.
- **Scheduled runners:** Support scheduled monitoring and notification execution through GitHub Actions mode.

---

## Repository Structure

```text
pulsewatch/
│
├── apps/
│   ├── api/
│   │   ├── prisma/
│   │   ├── src/
│   │   │   ├── routes/
│   │   │   ├── services/
│   │   │   ├── workers/
│   │   │   └── ...
│   │   └── tests/
│   │
│   └── web/
│       ├── app/
│       ├── components/
│       ├── lib/
│       └── ...
│
├── packages/
│   └── shared/
│
├── docs/
│   └── DOCKER.md
│
├── .github/
│   └── workflows/
│       ├── ci.yml
│       ├── monitor-runner.yml
│       ├── notification-runner.yml
│       └── ...
│
├── docker-compose.yml
├── package.json
├── package-lock.json
├── .env.example
└── README.md
```

_The structure above is a high-level overview; individual directories may contain additional modules and files._

---

## Getting Started

### Prerequisites

Install the following tools:

- Node.js 22 or later
- npm
- Docker Desktop or Docker Engine with Docker Compose
- Git

### 1. Clone the repository

```bash
git clone https://github.com/umeshkumar-git/pulsewatch.git

cd pulsewatch
```

### 2. Configure environment variables

Create your local environment file:

```bash
cp .env.example .env
```

Generate three independent secret values:

```bash
openssl rand -base64 48
openssl rand -hex 32
openssl rand -hex 32
```

Configure the generated values in `.env`:

| Variable               | Purpose                               |
| ---------------------- | ------------------------------------- |
| `POSTGRES_PASSWORD`    | PostgreSQL password                   |
| `ACCESS_TOKEN_SECRET`  | JWT access-token signing secret       |
| `METRICS_ACCESS_TOKEN` | Internal metrics authentication token |

Both application secrets must be at least 32 characters long.

Configure the remaining environment variables using `.env.example`.

**Important:** Never commit `.env` or expose secret values in source control.

### 3. Start with Docker Compose

Build and start the containerized application:

```bash
docker compose up -d --build
```

Check service status:

```bash
docker compose ps
```

Access the application:

| Service          | URL                                 |
| ---------------- | ----------------------------------- |
| Web Dashboard    | http://localhost:3000               |
| API Health Check | http://localhost:5001/api/v1/health |

The API container listens internally on port `5000` and is exposed to the host on port `5001`.

For detailed Docker setup, networking, security, and database backup/restore instructions, see [`docs/DOCKER.md`](docs/DOCKER.md).

---

## Native Development

For development without Docker, PostgreSQL and Redis must be available locally.

Use localhost database and Redis connection URLs instead of Docker service hostnames.

Install dependencies:

```bash
npm ci
```

Build the shared package:

```bash
npm run build --workspace=@pulsewatch/shared
```

For Prisma 7 CLI operations, use the API workspace executable from the repository root:

```bash
node apps/api/node_modules/prisma/build/index.js -v
```

This avoids accidentally using the incompatible root Prisma executable.

Start the frontend and API together:

```bash
npm run dev
```

Alternatively, start them independently:

```bash
npm run dev:web
```

```bash
npm run dev:api
```

The root development command starts the web application and API. Background workers are separate processes.

### Background Workers

Start the monitoring worker:

```bash
npm run worker --workspace=@pulsewatch/api
```

Start the notification worker:

```bash
npm run email:worker --workspace=@pulsewatch/api
```

Production worker commands:

```bash
npm run worker:start --workspace=@pulsewatch/api
```

```bash
npm run email:worker:start --workspace=@pulsewatch/api
```

### Scheduled Runners

The project also provides one-shot scheduled runners:

```bash
npm run monitor:runner --workspace=@pulsewatch/api
```

```bash
npm run notification:runner --workspace=@pulsewatch/api
```

These runners are distinct from the continuously running BullMQ workers. Their execution mode is controlled by the scheduler and notification environment variables.

---

## API Overview

Base URL:

```text
/api/v1
```

### Health

| Method | Endpoint       | Description                     |
| ------ | -------------- | ------------------------------- |
| GET    | `/health/live` | Process liveness check          |
| GET    | `/health`      | Database and Redis health check |

Example request:

```bash
curl -i http://localhost:5001/api/v1/health
```

### Authentication

| Method | Endpoint         | Description            |
| ------ | ---------------- | ---------------------- |
| POST   | `/auth/register` | Register a user        |
| POST   | `/auth/login`    | Authenticate a user    |
| POST   | `/auth/refresh`  | Refresh authentication |
| POST   | `/auth/logout`   | Logout                 |
| GET    | `/auth/me`       | Retrieve current user  |

### Monitors

| Method | Endpoint               | Description                 |
| ------ | ---------------------- | --------------------------- |
| POST   | `/monitors`            | Create a monitor            |
| GET    | `/monitors`            | List monitors               |
| GET    | `/monitors/dashboard`  | Retrieve dashboard data     |
| GET    | `/monitors/:id`        | Retrieve monitor details    |
| PATCH  | `/monitors/:id`        | Update a monitor            |
| DELETE | `/monitors/:id`        | Delete a monitor            |
| GET    | `/monitors/:id/uptime` | Retrieve uptime information |
| POST   | `/monitors/:id/pause`  | Pause a monitor             |
| POST   | `/monitors/:id/resume` | Resume a monitor            |

### Incidents

| Method | Endpoint         | Description               |
| ------ | ---------------- | ------------------------- |
| GET    | `/incidents`     | List incidents            |
| GET    | `/incidents/:id` | Retrieve incident details |

### Status Pages

| Method | Endpoint                     | Description                   |
| ------ | ---------------------------- | ----------------------------- |
| GET    | `/status-pages`              | List status pages             |
| POST   | `/status-pages`              | Create a status page          |
| GET    | `/status-pages/:id`          | Retrieve status page details  |
| PATCH  | `/status-pages/:id`          | Update a status page          |
| PUT    | `/status-pages/:id/monitors` | Update associated monitors    |
| DELETE | `/status-pages/:id`          | Delete a status page          |
| GET    | `/status-pages/public/:slug` | Retrieve a public status page |

### Internal Metrics

| Method | Endpoint            | Description                    |
| ------ | ------------------- | ------------------------------ |
| GET    | `/internal/metrics` | Retrieve protected API metrics |

The internal metrics endpoint requires the configured metrics access token.

Monitor, incident, and authenticated status-page management endpoints require valid authentication credentials. The public status-page endpoint does not require authentication.

---

## Testing & Quality Assurance

PulseWatch uses Vitest for automated testing.

### Type Checking

Run type checks across the shared, API, and web workspaces:

```bash
npm run typecheck
```

### Build

```bash
npm run build
```

### API Unit Tests

```bash
npm test --workspace=@pulsewatch/api
```

### API Integration Tests

```bash
npm run test:integration --workspace=@pulsewatch/api
```

### Redis Tests

```bash
npm run test:redis --workspace=@pulsewatch/api
```

### Frontend Tests

```bash
npm test --workspace=@pulsewatch/web
```

### Frontend Linting

```bash
npm run lint --workspace=@pulsewatch/web
```

### API Test Coverage

```bash
npm run test:coverage --workspace=@pulsewatch/api
```

### Frontend Test Coverage

```bash
npm run test:coverage --workspace=@pulsewatch/web
```

These scripts are defined in the respective workspace package configurations.

Tests requiring PostgreSQL or Redis need their respective test services and environment configuration.

---

## CI/CD & Automation

GitHub Actions workflows support automated quality checks and scheduled execution.

### Continuous Integration

The CI workflow includes:

- Dependency installation.
- Shared package build.
- API type checking and tests.
- Database-backed integration tests.
- Redis-backed tests.
- Frontend linting, type checking, tests, and build.
- Docker image build verification.

### Scheduled Monitoring

The monitor runner workflow supports scheduled execution and manual triggering.

### Scheduled Notifications

The notification runner workflow supports scheduled notification processing and manual triggering.

Both scheduled workflows require their configured GitHub Actions secrets, including `METRICS_ACCESS_TOKEN`.

### Deployment

Dockerfiles and Docker Compose provide containerized deployment preparation.

The deployment workflow currently serves as deployment preparation rather than a completed provider-specific automated production deployment. Actual deployment requires the appropriate infrastructure and credentials.

---

## Security & Reliability

Security and operational reliability are important parts of PulseWatch.

Implemented safeguards include:

- Password hashing with Argon2.
- JWT-based authentication.
- Input validation with Zod.
- Helmet security headers.
- Restricted CORS configuration.
- Rate limiting.
- Protected internal metrics.
- PostgreSQL and Redis health checks.
- Database connection and query timeouts.
- Bounded monitoring execution.
- Monitor locking and execution deadlines.
- Graceful worker shutdown.
- Notification recovery handling.

For production deployments, configure strong secrets, secure SMTP credentials, restricted network access, persistent database storage, and appropriate monitoring of application infrastructure.

---

## Documentation

Additional documentation:

- [Docker Deployment & Operations](docs/DOCKER.md)

---

## Roadmap

Potential future improvements include:

- Additional monitoring protocols and check types.
- Expanded notification integrations.
- More detailed historical analytics.
- Improved operational observability.
- Additional deployment automation.
- Enhanced public status-page customization.

---

## Screenshots

Project screenshots and dashboard demonstrations will be added here as the visual documentation is finalized.

---

## Contributing

Contributions, bug reports, and feature suggestions are welcome.

1. Fork the repository.
2. Create a feature branch.
3. Implement and test your changes.
4. Ensure type checking and relevant tests pass.
5. Open a pull request with a clear description of the changes.

Please avoid committing environment files, credentials, or other sensitive information.

---

## License

This project is licensed under the MIT License. See the [LICENSE](LICENSE) file for details.


---

## Author

**Umesh Kumar Shah**

GitHub: [@umeshkumar-git](https://github.com/umeshkumar-git)

Project Repository: [PulseWatch](https://github.com/umeshkumar-git/pulsewatch)

---

**PulseWatch — Monitor availability. Detect incidents. Understand reliability.**
