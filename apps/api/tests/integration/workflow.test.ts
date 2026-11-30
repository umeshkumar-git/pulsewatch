import crypto from "node:crypto";
import express from "express";
import { RedisStore, type RedisReply } from "rate-limit-redis";
import request from "supertest";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import app from "../../src/app";
import { prisma } from "../../src/config/database";
import { redisClient } from "../../src/config/redis";
import { createRateLimiter } from "../../src/middleware/rate-limit";
import { processMonitorCheck } from "../../src/workers/monitor.processor";

const createdUserIds: string[] = [];
const createdMonitorIds: string[] = [];
const testRateLimitPrefixes: string[] = [];

async function deletePrefixKeys(prefixPattern: string) {
	let cursor = "0";
	do {
		const [nextCursor, keys] = await redisClient.scan(
			cursor,
			"MATCH",
			prefixPattern,
			"COUNT",
			100,
		);
		cursor = nextCursor;
		if (keys.length > 0) {
			await redisClient.del(...keys);
		}
	} while (cursor !== "0");
}

describe("End-to-end PostgreSQL and Redis workflow integration tests", () => {
	afterEach(async () => {
		for (const monitorId of createdMonitorIds.splice(0)) {
			await redisClient.del(`pulsewatch:monitor-lock:${monitorId}`);
		}

		for (const prefix of testRateLimitPrefixes.splice(0)) {
			await deletePrefixKeys(`${prefix}*`);
		}

		if (createdUserIds.length > 0) {
			await prisma.user.deleteMany({
				where: { id: { in: createdUserIds.splice(0) } },
			});
		}
	});

	afterAll(async () => {
		// Keep shared Prisma and Redis clients open for the rest of the suite.
	});

	it("executes full user, monitor, worker check, incident, notification, status-page, SSRF, cross-user, and rate-limit workflow", async () => {
		const unique = crypto.randomUUID();
		const emailA = `workflow-a-${unique}@example.com`;
		const emailB = `workflow-b-${unique}@example.com`;
		const password = "WorkflowPassword123!";

		// 1. Register user A and user B
		const regA = await request(app).post("/api/v1/auth/register").send({
			name: "Workflow User A",
			email: emailA,
			password,
		});
		expect(regA.status).toBe(201);
		createdUserIds.push(regA.body.data.user.id);

		const regB = await request(app).post("/api/v1/auth/register").send({
			name: "Workflow User B",
			email: emailB,
			password,
		});
		expect(regB.status).toBe(201);
		createdUserIds.push(regB.body.data.user.id);
		const tokenB = regB.body.data.accessToken as string;

		// 2. Log in user A
		const loginA = await request(app).post("/api/v1/auth/login").send({
			email: emailA,
			password,
		});
		expect(loginA.status).toBe(200);
		const tokenA = loginA.body.data.accessToken as string;

		// 3. Create an authenticated monitor
		const monitorRes = await request(app)
			.post("/api/v1/monitors")
			.set("Authorization", `Bearer ${tokenA}`)
			.send({
				name: "Workflow API",
				url: "https://example.com",
				failureThreshold: 2,
				recoveryThreshold: 2,
			});
		expect(monitorRes.status).toBe(201);
		const monitorId = monitorRes.body.data.monitor.id as string;
		createdMonitorIds.push(monitorId);

		// 4. Execute initial healthy monitor check and persist result
		await processMonitorCheck({ monitorId }, async () => ({
			success: true,
			statusCode: 200,
			latencyMs: 45,
			errorMessage: null,
		}));

		const upMonitor = await prisma.monitor.findUnique({
			where: { id: monitorId },
		});
		expect(upMonitor?.status).toBe("UP");

		// 5-7. Trigger failure threshold -> verify incident & notification creation
		for (let i = 0; i < 2; i++) {
			await processMonitorCheck({ monitorId }, async () => ({
				success: false,
				statusCode: 503,
				latencyMs: 120,
				errorMessage: "HTTP 503",
			}));
		}

		const downMonitor = await prisma.monitor.findUnique({
			where: { id: monitorId },
		});
		expect(downMonitor?.status).toBe("DOWN");

		const openIncidents = await prisma.incident.findMany({
			where: { monitorId, status: "OPEN" },
			include: { notifications: true },
		});
		expect(openIncidents).toHaveLength(1);
		expect(
			openIncidents[0].notifications.some(
				(n) =>
					n.eventType === "INCIDENT_OPENED" && n.status === "PENDING",
			),
		).toBe(true);

		// 8-10. Trigger recovery -> verify incident resolution & notification
		for (let i = 0; i < 2; i++) {
			await processMonitorCheck({ monitorId }, async () => ({
				success: true,
				statusCode: 200,
				latencyMs: 40,
				errorMessage: null,
			}));
		}

		const recoveredMonitor = await prisma.monitor.findUnique({
			where: { id: monitorId },
		});
		expect(recoveredMonitor?.status).toBe("UP");

		const resolvedIncidents = await prisma.incident.findMany({
			where: { monitorId, status: "RESOLVED" },
			include: { notifications: true },
		});
		expect(resolvedIncidents).toHaveLength(1);
		expect(resolvedIncidents[0].resolvedAt).not.toBeNull();
		expect(
			resolvedIncidents[0].notifications.some(
				(n) =>
					n.eventType === "INCIDENT_RESOLVED" &&
					n.status === "PENDING",
			),
		).toBe(true);

		// 11. Retrieve incident history and filters via API
		const openFilterRes = await request(app)
			.get(`/api/v1/incidents?status=OPEN&monitorId=${monitorId}`)
			.set("Authorization", `Bearer ${tokenA}`);
		expect(openFilterRes.status).toBe(200);
		expect(openFilterRes.body.data.incidents).toHaveLength(0);

		const resolvedFilterRes = await request(app)
			.get(`/api/v1/incidents?status=RESOLVED&monitorId=${monitorId}`)
			.set("Authorization", `Bearer ${tokenA}`);
		expect(resolvedFilterRes.status).toBe(200);
		expect(resolvedFilterRes.body.data.incidents).toHaveLength(1);

		// 12. Create and retrieve a public status page
		const slug = `workflow-status-${unique.slice(0, 8)}`;
		const createPageRes = await request(app)
			.post("/api/v1/status-pages")
			.set("Authorization", `Bearer ${tokenA}`)
			.send({
				title: "Workflow Status",
				slug,
				monitorIds: [monitorId],
			});
		expect(createPageRes.status).toBe(201);

		const publicPageRes = await request(app).get(
			`/api/v1/status-pages/public/${slug}`,
		);
		expect(publicPageRes.status).toBe(200);
		expect(publicPageRes.body.data.page.monitors).toHaveLength(1);

		// 13. Verify cross-user access is rejected
		const crossUserMonitor = await request(app)
			.get(`/api/v1/monitors/${monitorId}`)
			.set("Authorization", `Bearer ${tokenB}`);
		expect(crossUserMonitor.status).toBe(404);

		const crossUserIncident = await request(app)
			.get(`/api/v1/incidents/${resolvedIncidents[0].id}`)
			.set("Authorization", `Bearer ${tokenB}`);
		expect(crossUserIncident.status).toBe(404);

		// 14. Verify SSRF protections reject local/metadata URLs
		for (const unsafeUrl of [
			"http://127.0.0.1",
			"http://169.254.169.254/latest/meta-data/",
			"http://metadata.google.internal/computeMetadata/v1/",
		]) {
			const ssrfRes = await request(app)
				.post("/api/v1/monitors")
				.set("Authorization", `Bearer ${tokenA}`)
				.send({ name: "SSRF Attempt", url: unsafeUrl });
			expect(ssrfRes.status).toBe(400);
		}

		// 15. Verify Redis-backed rate limiting
		const prefix = `rl:workflow-test:${unique}:`;
		testRateLimitPrefixes.push(prefix);
		const limitedApp = express();
		limitedApp.set("trust proxy", true);
		const limiter = createRateLimiter({
			limit: 2,
			windowMs: 2000,
			prefix,
			keyStrategy: "ip",
			message: "Too many workflow requests.",
			store: new RedisStore({
				prefix,
				sendCommand: (command: string, ...args: string[]) =>
					redisClient.call(command, ...args) as Promise<RedisReply>,
			}),
			skipInTest: false,
		});
		limitedApp.get("/ping", limiter, (_req, res) => {
			res.status(200).json({ ok: true });
		});

		expect(
			(await request(limitedApp).get("/ping").set("X-Forwarded-For", "198.51.100.77"))
				.status,
		).toBe(200);
		expect(
			(await request(limitedApp).get("/ping").set("X-Forwarded-For", "198.51.100.77"))
				.status,
		).toBe(200);
		expect(
			(await request(limitedApp).get("/ping").set("X-Forwarded-For", "198.51.100.77"))
				.status,
		).toBe(429);
	});
});
