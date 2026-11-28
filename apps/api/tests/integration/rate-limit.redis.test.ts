import express from "express";
import Redis from "ioredis";
import { RedisStore, type RedisReply } from "rate-limit-redis";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { redisConnection } from "../../src/config/redis";
import { createRateLimiter } from "../../src/middleware/rate-limit";

const RUN_PREFIX = `rl:test:${Date.now()}:${Math.random()
	.toString(36)
	.slice(2)}:`;

const redisClientA = new Redis({
	...redisConnection,
	lazyConnect: true,
	maxRetriesPerRequest: 1,
});

const redisClientB = new Redis({
	...redisConnection,
	lazyConnect: true,
	maxRetriesPerRequest: 1,
});

function makeTestPrefix(name: string): string {
	return `${RUN_PREFIX}${name}:`;
}

function createApiInstance(
	client: Redis,
	prefix: string,
	options?: {
		limit?: number;
		windowMs?: number;
		passOnStoreError?: boolean;
	},
) {
	const store = new RedisStore({
		prefix,
		sendCommand: (command: string, ...args: string[]) =>
			client.call(command, ...args) as Promise<RedisReply>,
	});

	const limiter = createRateLimiter({
		limit: options?.limit ?? 2,
		windowMs: options?.windowMs ?? 1500,
		prefix,
		keyStrategy: "ip",
		message: "Too many requests. Please try again later.",
		store,
		skipInTest: false,
		passOnStoreError: options?.passOnStoreError ?? true,
	});

	const app = express();
	app.set("trust proxy", true);
	app.get("/limited", limiter, (_req, res) => {
		res.status(200).json({ success: true });
	});

	return app;
}

async function deleteTestPrefixKeys(
	client: Redis,
	prefixPattern: string,
): Promise<number> {
	let cursor = "0";
	let deleted = 0;

	do {
		const [nextCursor, keys] = await client.scan(
			cursor,
			"MATCH",
			prefixPattern,
			"COUNT",
			100,
		);
		cursor = nextCursor;

		if (keys.length > 0) {
			deleted += await client.del(...keys);
		}
	} while (cursor !== "0");

	return deleted;
}

describe("Distributed rate limiting - real Redis integration", () => {
	beforeAll(async () => {
		try {
			await Promise.all([redisClientA.connect(), redisClientB.connect()]);
			const [pongA, pongB] = await Promise.all([
				redisClientA.ping(),
				redisClientB.ping(),
			]);
			expect(pongA).toBe("PONG");
			expect(pongB).toBe("PONG");
		} catch (error) {
			const detail =
				error instanceof Error ? error.message : String(error);
			throw new Error(
				`Local Redis server is unavailable for distributed rate-limit tests (${detail}). Start Redis on 127.0.0.1:6379 before running npm --prefix apps/api run test:redis.`,
			);
		}
	});

	afterAll(async () => {
		try {
			if (redisClientA.status === "ready") {
				await deleteTestPrefixKeys(redisClientA, `${RUN_PREFIX}*`);
			}
		} finally {
			await Promise.allSettled([
				redisClientA.quit(),
				redisClientB.quit(),
			]);
		}
	});

	it("shares a distributed counter from instance A to instance B", async () => {
		const prefix = makeTestPrefix("shared-ab");
		const appA = createApiInstance(redisClientA, prefix);
		const appB = createApiInstance(redisClientB, prefix);
		const clientIp = "198.51.100.10";

		const res1 = await request(appA)
			.get("/limited")
			.set("X-Forwarded-For", clientIp);
		const res2 = await request(appA)
			.get("/limited")
			.set("X-Forwarded-For", clientIp);
		const res3 = await request(appB)
			.get("/limited")
			.set("X-Forwarded-For", clientIp);

		expect(res1.status).toBe(200);
		expect(res2.status).toBe(200);
		expect(res3.status).toBe(429);
	});

	it("shares a distributed counter in reverse direction (B -> A -> B)", async () => {
		const prefix = makeTestPrefix("shared-ba");
		const appA = createApiInstance(redisClientA, prefix);
		const appB = createApiInstance(redisClientB, prefix);
		const clientIp = "198.51.100.20";

		const res1 = await request(appB)
			.get("/limited")
			.set("X-Forwarded-For", clientIp);
		const res2 = await request(appA)
			.get("/limited")
			.set("X-Forwarded-For", clientIp);
		const res3 = await request(appB)
			.get("/limited")
			.set("X-Forwarded-For", clientIp);

		expect(res1.status).toBe(200);
		expect(res2.status).toBe(200);
		expect(res3.status).toBe(429);
	});

	it("returns HTTP 429 with Retry-After and draft-8 headers without legacy headers", async () => {
		const prefix = makeTestPrefix("headers");
		const appA = createApiInstance(redisClientA, prefix);
		const appB = createApiInstance(redisClientB, prefix);
		const clientIp = "198.51.100.30";

		await request(appA).get("/limited").set("X-Forwarded-For", clientIp);
		await request(appA).get("/limited").set("X-Forwarded-For", clientIp);

		const blocked = await request(appB)
			.get("/limited")
			.set("X-Forwarded-For", clientIp);

		expect(blocked.status).toBe(429);
		expect(blocked.body).toEqual({
			success: false,
			message: "Too many requests. Please try again later.",
		});
		expect(Number(blocked.headers["retry-after"])).toBeGreaterThanOrEqual(
			1,
		);
		expect(blocked.headers["ratelimit"]).toBeDefined();
		expect(blocked.headers["ratelimit-policy"]).toBeDefined();
		expect(blocked.headers["x-ratelimit-limit"]).toBeUndefined();
		expect(blocked.headers["x-ratelimit-remaining"]).toBeUndefined();
		expect(blocked.headers["x-ratelimit-reset"]).toBeUndefined();
	});

	it("resets the distributed counter after the window expires", async () => {
		const prefix = makeTestPrefix("expiry");
		const windowMs = 1000;
		const appA = createApiInstance(redisClientA, prefix, {
			limit: 2,
			windowMs,
		});
		const appB = createApiInstance(redisClientB, prefix, {
			limit: 2,
			windowMs,
		});
		const clientIp = "198.51.100.40";

		expect(
			(await request(appA).get("/limited").set("X-Forwarded-For", clientIp))
				.status,
		).toBe(200);
		expect(
			(await request(appA).get("/limited").set("X-Forwarded-For", clientIp))
				.status,
		).toBe(200);
		expect(
			(await request(appB).get("/limited").set("X-Forwarded-For", clientIp))
				.status,
		).toBe(429);

		// Wait past the 1s window with a safety margin.
		await new Promise((resolve) => setTimeout(resolve, 1250));

		const afterExpiry = await request(appB)
			.get("/limited")
			.set("X-Forwarded-For", clientIp);

		expect(afterExpiry.status).toBe(200);
	});

	it("keeps distinct client IPs isolated across instances", async () => {
		const prefix = makeTestPrefix("isolation");
		const appA = createApiInstance(redisClientA, prefix);
		const appB = createApiInstance(redisClientB, prefix);

		await request(appA)
			.get("/limited")
			.set("X-Forwarded-For", "198.51.100.51");
		await request(appA)
			.get("/limited")
			.set("X-Forwarded-For", "198.51.100.51");

		const blockedClient1 = await request(appB)
			.get("/limited")
			.set("X-Forwarded-For", "198.51.100.51");
		const allowedClient2 = await request(appB)
			.get("/limited")
			.set("X-Forwarded-For", "198.51.100.52");

		expect(blockedClient1.status).toBe(429);
		expect(allowedClient2.status).toBe(200);
	});

	it("fails open when a Redis command fails under passOnStoreError: true", async () => {
		const prefix = makeTestPrefix("fail-open");
		const errorSpy = vi
			.spyOn(console, "error")
			.mockImplementation(() => {});

		const faultyClient = {
			call: vi
				.fn()
				.mockImplementation(async (command: string, ...args: string[]) => {
					if (command === "SCRIPT" && args[0] === "LOAD") {
						return redisClientA.call(command, ...args);
					}
					throw new Error("Simulated Redis command failure");
				}),
		} as unknown as Redis;

		const app = createApiInstance(faultyClient, prefix, {
			passOnStoreError: true,
		});

		const res = await request(app)
			.get("/limited")
			.set("X-Forwarded-For", "198.51.100.60");

		expect(res.status).toBe(200);
		expect(errorSpy).toHaveBeenCalled();

		errorSpy.mockRestore();
	});
});
