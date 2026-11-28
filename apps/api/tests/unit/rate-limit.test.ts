import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { redisCallMock, redisClientMock } = vi.hoisted(() => {
	const callMock = vi.fn();
	return {
		redisCallMock: callMock,
		redisClientMock: {
			call: callMock,
		},
	};
});

vi.mock("../../src/config/env", () => ({
	env: {
		NODE_ENV: "test",
		ACCESS_TOKEN_SECRET: "test-access-token-secret-minimum-32-chars",
		REDIS_URL: "redis://localhost:6379",
	},
}));

vi.mock("../../src/config/database", () => ({
	prisma: {},
}));

vi.mock("../../src/config/redis", () => ({
	redisClient: redisClientMock,
	redisConnection: {},
}));

vi.mock("../../src/queues/monitor.queue", () => ({
	scheduleMonitorCheck: vi.fn(),
	unscheduleMonitorCheck: vi.fn(),
}));

import {
	RATE_LIMIT_POLICIES,
	authRateLimit,
	createRateLimiter,
	getIpRateLimitKey,
	getUserRateLimitKey,
	incidentWriteRateLimit,
	monitorWriteRateLimit,
	publicStatusRateLimit,
	statusPageWriteRateLimit,
} from "../../src/middleware/rate-limit";
import authRoutes from "../../src/modules/auth/auth.routes";
import incidentRoutes from "../../src/modules/incidents/incident.routes";
import monitorRoutes from "../../src/modules/monitors/monitor.routes";
import statusPageRoutes from "../../src/modules/status-pages/status-page.routes";

function setupFakeRedisCounters() {
	const counters = new Map<string, number>();

	redisCallMock.mockImplementation(async (command: string, ...args: string[]) => {
		if (command === "SCRIPT" && args[0] === "LOAD") {
			return "fake-sha";
		}

		if (command === "EVALSHA") {
			const key = args[2];
			const windowMs = Number(args[3] ?? 60_000);
			const next = (counters.get(key) ?? 0) + 1;
			counters.set(key, next);
			return [next, windowMs];
		}

		return null;
	});

	return counters;
}

describe("rate-limit middleware", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("defines distinct Redis prefixes and expected policies for all categories", () => {
		const prefixes = Object.values(RATE_LIMIT_POLICIES).map(
			(policy) => policy.prefix,
		);

		expect(new Set(prefixes).size).toBe(prefixes.length);
		expect(RATE_LIMIT_POLICIES.auth).toMatchObject({
			limit: 10,
			windowMs: 15 * 60 * 1000,
			keyStrategy: "ip",
			prefix: "rl:auth:",
		});
		expect(RATE_LIMIT_POLICIES.monitorWrite).toMatchObject({
			limit: 30,
			windowMs: 60 * 1000,
			keyStrategy: "user",
			prefix: "rl:monitors:write:",
		});
		expect(RATE_LIMIT_POLICIES.statusPageWrite).toMatchObject({
			limit: 20,
			windowMs: 60 * 1000,
			keyStrategy: "user",
			prefix: "rl:status-pages:write:",
		});
		expect(RATE_LIMIT_POLICIES.incidentWrite).toMatchObject({
			limit: 30,
			windowMs: 60 * 1000,
			keyStrategy: "user",
			prefix: "rl:incidents:write:",
		});
		expect(RATE_LIMIT_POLICIES.publicStatus).toMatchObject({
			limit: 60,
			windowMs: 60 * 1000,
			keyStrategy: "ip",
			prefix: "rl:status-pages:public:",
		});
	});

	it("normalizes IPv6 addresses to a subnet key via ipKeyGenerator", () => {
		const reqA = {
			ip: "2001:db8:abcd:0012::1",
			socket: { remoteAddress: "2001:db8:abcd:0012::1" },
		} as unknown as express.Request;
		const reqB = {
			ip: "2001:db8:abcd:0012::99",
			socket: { remoteAddress: "2001:db8:abcd:0012::99" },
		} as unknown as express.Request;
		const reqOther = {
			ip: "2001:db8:ffff:0001::1",
			socket: { remoteAddress: "2001:db8:ffff:0001::1" },
		} as unknown as express.Request;

		const keyA = getIpRateLimitKey(reqA);
		const keyB = getIpRateLimitKey(reqB);
		const keyOther = getIpRateLimitKey(reqOther);

		expect(keyA).toBe(keyB);
		expect(keyA).not.toBe(keyOther);
	});

	it("scopes user keys to req.user.id and falls back to IP when req.user is absent", () => {
		const userReq = {
			user: { id: "user-123" },
			ip: "203.0.113.10",
			socket: {},
		} as unknown as express.Request;

		const anonReq = {
			ip: "203.0.113.10",
			socket: {},
		} as unknown as express.Request;

		expect(getUserRateLimitKey(userReq)).toBe("user:user-123");
		expect(getUserRateLimitKey(anonReq)).toBe("ip:203.0.113.10");
	});

	it("enforces auth limiter via RedisStore and returns 429 with draft-8 and Retry-After headers", async () => {
		const counters = setupFakeRedisCounters();
		const app = express();
		app.set("trust proxy", true);

		const limiter = createRateLimiter({
			...RATE_LIMIT_POLICIES.auth,
			skipInTest: false,
		});

		app.post("/login", limiter, (_req, res) => {
			res.status(200).json({ success: true });
		});

		for (let i = 0; i < 10; i++) {
			const res = await request(app)
				.post("/login")
				.set("X-Forwarded-For", "198.51.100.42");
			expect(res.status).toBe(200);
			expect(res.headers["ratelimit"]).toBeDefined();
			expect(res.headers["ratelimit-policy"]).toBeDefined();
			expect(res.headers["x-ratelimit-limit"]).toBeUndefined();
		}

		const blocked = await request(app)
			.post("/login")
			.set("X-Forwarded-For", "198.51.100.42");

		expect(blocked.status).toBe(429);
		expect(blocked.body).toEqual({
			success: false,
			message: RATE_LIMIT_POLICIES.auth.message,
		});
		expect(blocked.headers["retry-after"]).toBeDefined();
		expect(blocked.headers["ratelimit"]).toBeDefined();
		expect(blocked.headers["ratelimit-policy"]).toBeDefined();
		expect(blocked.headers["x-ratelimit-limit"]).toBeUndefined();

		expect([...counters.keys()]).toEqual(["rl:auth:198.51.100.42"]);
	});

	it("isolates monitor write counters per authenticated user and uses a separate Redis prefix", async () => {
		const counters = setupFakeRedisCounters();
		const app = express();

		const limiter = createRateLimiter({
			...RATE_LIMIT_POLICIES.monitorWrite,
			limit: 2,
			skipInTest: false,
		});

		app.use((req, _res, next) => {
			const userId = req.header("x-test-user");
			if (userId) {
				req.user = { id: userId };
			}
			next();
		});

		app.post("/monitors", limiter, (_req, res) => {
			res.status(201).json({ success: true });
		});

		expect(
			(await request(app).post("/monitors").set("x-test-user", "user-a"))
				.status,
		).toBe(201);
		expect(
			(await request(app).post("/monitors").set("x-test-user", "user-a"))
				.status,
		).toBe(201);
		expect(
			(await request(app).post("/monitors").set("x-test-user", "user-a"))
				.status,
		).toBe(429);

		// A different authenticated user has an independent counter.
		expect(
			(await request(app).post("/monitors").set("x-test-user", "user-b"))
				.status,
		).toBe(201);

		expect(counters.get("rl:monitors:write:user:user-a")).toBe(3);
		expect(counters.get("rl:monitors:write:user:user-b")).toBe(1);
	});

	it("enforces public status limiter without authentication", async () => {
		const counters = setupFakeRedisCounters();
		const app = express();
		app.set("trust proxy", true);

		const limiter = createRateLimiter({
			...RATE_LIMIT_POLICIES.publicStatus,
			limit: 2,
			skipInTest: false,
		});

		app.get("/public/:slug", limiter, (_req, res) => {
			res.status(200).json({ success: true });
		});

		expect(
			(
				await request(app)
					.get("/public/acme")
					.set("X-Forwarded-For", "203.0.113.9")
			).status,
		).toBe(200);
		expect(
			(
				await request(app)
					.get("/public/acme")
					.set("X-Forwarded-For", "203.0.113.9")
			).status,
		).toBe(200);

		const blocked = await request(app)
			.get("/public/acme")
			.set("X-Forwarded-For", "203.0.113.9");

		expect(blocked.status).toBe(429);
		expect(blocked.body).toEqual({
			success: false,
			message: RATE_LIMIT_POLICIES.publicStatus.message,
		});
		expect(blocked.headers["retry-after"]).toBeDefined();
		expect([...counters.keys()]).toEqual([
			"rl:status-pages:public:203.0.113.9",
		]);
	});

	it("fails open when RedisStore errors occur under passOnStoreError: true", async () => {
		const errorSpy = vi
			.spyOn(console, "error")
			.mockImplementation(() => {});

		redisCallMock.mockImplementation(async (command: string, ...args: string[]) => {
			if (command === "SCRIPT" && args[0] === "LOAD") {
				return "fake-sha";
			}
			throw new Error("ECONNREFUSED Redis unavailable");
		});

		const app = express();
		const limiter = createRateLimiter({
			...RATE_LIMIT_POLICIES.auth,
			skipInTest: false,
			passOnStoreError: true,
		});

		app.post("/login", limiter, (_req, res) => {
			res.status(200).json({ success: true });
		});

		const res = await request(app).post("/login");
		expect(res.status).toBe(200);
		expect(errorSpy).toHaveBeenCalled();

		errorSpy.mockRestore();
	});

	it("never disables rate limiting in production when NODE_ENV is not test", async () => {
		vi.stubEnv("NODE_ENV", "production");
		setupFakeRedisCounters();

		const app = express();
		const limiter = createRateLimiter({
			...RATE_LIMIT_POLICIES.auth,
			limit: 1,
		});

		app.post("/login", limiter, (_req, res) => {
			res.status(200).json({ success: true });
		});

		expect((await request(app).post("/login")).status).toBe(200);
		expect((await request(app).post("/login")).status).toBe(429);
	});
});

describe("route rate-limit middleware wiring", () => {
	function getRouteMiddleware(
		router: express.Router,
		method: string,
		path: string,
	) {
		const layer = router.stack.find(
			(entry) =>
				entry.route &&
				entry.route.path === path &&
				(entry.route as unknown as { methods: Record<string, boolean> })
					.methods[method.toLowerCase()],
		);

		return layer?.route?.stack.map((s) => s.handle) ?? [];
	}

	it("applies authRateLimit to register, login, and refresh, but not logout or /me", () => {
		expect(getRouteMiddleware(authRoutes, "post", "/register")).toContain(
			authRateLimit,
		);
		expect(getRouteMiddleware(authRoutes, "post", "/login")).toContain(
			authRateLimit,
		);
		expect(getRouteMiddleware(authRoutes, "post", "/refresh")).toContain(
			authRateLimit,
		);
		expect(getRouteMiddleware(authRoutes, "post", "/logout")).not.toContain(
			authRateLimit,
		);
		expect(getRouteMiddleware(authRoutes, "get", "/me")).not.toContain(
			authRateLimit,
		);
	});

	it("applies monitorWriteRateLimit to monitor write routes and not read routes", () => {
		for (const [method, path] of [
			["post", "/"],
			["patch", "/:id"],
			["delete", "/:id"],
			["post", "/:id/pause"],
			["post", "/:id/resume"],
		] as const) {
			expect(getRouteMiddleware(monitorRoutes, method, path)).toContain(
				monitorWriteRateLimit,
			);
		}

		for (const [method, path] of [
			["get", "/"],
			["get", "/dashboard"],
			["get", "/:id/uptime"],
			["get", "/:id"],
		] as const) {
			expect(
				getRouteMiddleware(monitorRoutes, method, path),
			).not.toContain(monitorWriteRateLimit);
		}
	});

	it("applies publicStatusRateLimit to /public/:slug before requireAuth and statusPageWriteRateLimit only to writes", () => {
		expect(
			getRouteMiddleware(statusPageRoutes, "get", "/public/:slug"),
		).toContain(publicStatusRateLimit);

		for (const [method, path] of [
			["post", "/"],
			["patch", "/:id"],
			["put", "/:id/monitors"],
			["delete", "/:id"],
		] as const) {
			expect(
				getRouteMiddleware(statusPageRoutes, method, path),
			).toContain(statusPageWriteRateLimit);
		}

		for (const [method, path] of [
			["get", "/"],
			["get", "/:id"],
		] as const) {
			expect(
				getRouteMiddleware(statusPageRoutes, method, path),
			).not.toContain(statusPageWriteRateLimit);
		}
	});

	it("does not apply write-specific rate limiters to read-only incident routes", () => {
		expect(getRouteMiddleware(incidentRoutes, "get", "/")).not.toContain(
			incidentWriteRateLimit,
		);
		expect(getRouteMiddleware(incidentRoutes, "get", "/:id")).not.toContain(
			incidentWriteRateLimit,
		);
	});
});
