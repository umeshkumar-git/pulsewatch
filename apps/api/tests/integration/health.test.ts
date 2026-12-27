import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

// Prevent monitor scheduling from opening Redis connections in this test.
vi.mock("../../src/queues/monitor.queue", () => ({
	scheduleMonitorCheck: vi.fn(),
	unscheduleMonitorCheck: vi.fn(),
}));

import app from "../../src/app";
import { prisma } from "../../src/config/database";
import { redisClient } from "../../src/config/redis";

describe("GET /api/v1/health/live", () => {
        afterEach(() => {
                vi.restoreAllMocks();
        });

	it("returns 200 without checking database or Redis", async () => {
		const databaseCheck = vi.spyOn(prisma, "$queryRaw");
		const redisCheck = vi.spyOn(redisClient, "ping");

		const response = await request(app)
			.get("/api/v1/health/live")
			.expect("Content-Type", /json/)
			.expect(200);

		expect(response.body.success).toBe(true);
		expect(response.body.data.api).toBe("running");
		expect(response.body.data.timestamp).toBeDefined();

		expect(databaseCheck).not.toHaveBeenCalled();
		expect(redisCheck).not.toHaveBeenCalled();
	});
});

describe("GET /api/v1/health", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("returns healthy when the API, database, and Redis are available", async () => {
		const response = await request(app)
			.get("/api/v1/health")
			.expect("Content-Type", /json/)
			.expect(200);

		expect(response.body.success).toBe(true);
		expect(response.body.data.api).toBe("healthy");
		expect(response.body.data.database).toBe("connected");
		expect(response.body.data.redis).toBe("connected");
	});

	it("returns 503 when Redis is unavailable", async () => {
		vi.spyOn(redisClient, "ping").mockRejectedValue(
			new Error("Redis unavailable"),
		);

		const response = await request(app).get("/api/v1/health").expect(503);

		expect(response.body.success).toBe(false);
		expect(response.body.data.database).toBe("connected");
		expect(response.body.data.redis).toBe("disconnected");
	});

	it("returns 503 when the database is unavailable", async () => {
		vi.spyOn(prisma, "$queryRaw").mockRejectedValue(
			new Error("Database unavailable"),
		);

		const response = await request(app).get("/api/v1/health").expect(503);

		expect(response.body.success).toBe(false);
		expect(response.body.data.database).toBe("disconnected");
		expect(response.body.data.redis).toBe("connected");
	});

	it("returns 503 when both dependencies are unavailable", async () => {
		vi.spyOn(prisma, "$queryRaw").mockRejectedValue(
			new Error("Database unavailable"),
		);
		vi.spyOn(redisClient, "ping").mockRejectedValue(
			new Error("Redis unavailable"),
		);

		const response = await request(app).get("/api/v1/health").expect(503);

		expect(response.body.success).toBe(false);
		expect(response.body.data.database).toBe("disconnected");
		expect(response.body.data.redis).toBe("disconnected");
	});
});

afterAll(async () => {
	await prisma.$disconnect();
});
