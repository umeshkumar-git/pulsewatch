import statusPageRoutes from "./modules/status-pages/status-page.routes";
import incidentRoutes from "./modules/incidents/incident.routes";
import monitorRoutes from "./modules/monitors/monitor.routes";
import metricsRoutes from "./modules/metrics/metrics.routes";
import cookieParser from "cookie-parser";
import { redisClient } from "./config/redis";
import authRoutes from "./modules/auth/auth.routes";
import express from "express";
import cors from "cors";
import helmet from "helmet";

import { env } from "./config/env";
import { prisma } from "./config/database";

import { requestIdMiddleware } from "./middleware/request-id";
import { logger } from "./utils/logger";
import { requestLoggerMiddleware } from "./middleware/request-logger";

const app = express();

app.disable("x-powered-by");

app.use(helmet());

app.use(requestIdMiddleware);
app.use(requestLoggerMiddleware);

app.use(
	cors({
		origin: env.WEB_URL,
		credentials: true,
	}),
);

app.use(express.json({ limit: "10kb" }));
app.use(cookieParser());

// Prevent browser caching and conditional 304 responses for auth endpoints.
app.use("/api/v1/auth", (req, res, next) => {
	res.setHeader("Cache-Control", "no-store");
	delete req.headers["if-none-match"];
	delete req.headers["if-modified-since"];
	next();
});

app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/monitors", monitorRoutes);
app.use("/api/v1/incidents", incidentRoutes);
app.use("/api/v1/status-pages", statusPageRoutes);
app.use("/api/v1/internal/metrics", metricsRoutes);

// Liveness check: confirms the API process is running.
// Does not depend on PostgreSQL or Redis.
app.get("/api/v1/health/live", (_req, res) => {
	return res.status(200).json({
		success: true,
		message: "PulseWatch API is alive",
		data: {
			api: "running",
			timestamp: new Date().toISOString(),
		},
	});
});

app.get("/api/v1/health", async (_req, res) => {
	let database: "connected" | "disconnected" = "connected";
	let redis: "connected" | "disconnected" = "connected";

	try {
		await prisma.$queryRaw`SELECT 1`;
	} catch (error) {
		database = "disconnected";

		logger.error({
			component: "health",
			event: "database.health_check_failed",
			message: "Database health check failed",
			error,
		});
	}

	try {
		const pong = await redisClient.ping();

		if (pong !== "PONG") {
			redis = "disconnected";
		}
	} catch (error) {
		redis = "disconnected";

		logger.error({
			component: "health",
			event: "redis.health_check_failed",
			message: "Redis health check failed",
			error,
		});
	}

	const healthy = database === "connected" && redis === "connected";

	return res.status(healthy ? 200 : 503).json({
		success: healthy,
		message: healthy
			? "PulseWatch API is running"
			: "One or more dependencies are unavailable",
		data: {
			api: "healthy",
			database,
			redis,
			environment: env.NODE_ENV,
			timestamp: new Date().toISOString(),
		},
	});
});

app.use((_req, res) => {
	res.status(404).json({
		success: false,
		message: "Route not found",
	});
});

export default app;
