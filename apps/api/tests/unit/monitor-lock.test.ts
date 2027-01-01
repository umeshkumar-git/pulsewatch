import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const redisMock = vi.hoisted(() => ({
	status: "ready",
	set: vi.fn(),
	eval: vi.fn(),
	get: vi.fn(),
}));

vi.mock("../../src/config/redis", () => ({
	monitorLockRedisClient: redisMock,
}));

vi.mock("node:crypto", () => ({
	randomUUID: vi.fn(() => "test-lock-token"),
}));

import { logger } from "../../src/utils/logger";
import { acquireMonitorLock } from "../../src/workers/monitor-lock";

describe("acquireMonitorLock", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();

		redisMock.status = "ready";
		redisMock.set.mockResolvedValue("OK");

		vi.spyOn(logger, "info").mockImplementation(() => {});
		vi.spyOn(logger, "error").mockImplementation(() => {});
		redisMock.eval.mockResolvedValue(1);
		redisMock.get.mockResolvedValue("test-lock-token");
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("acquires a lock using an atomic Redis SET", async () => {
		const lock = await acquireMonitorLock("monitor-1");

		expect(lock).not.toBeNull();
		expect(redisMock.set).toHaveBeenCalledWith(
			"pulsewatch:monitor-lock:monitor-1",
			"test-lock-token",
			"PX",
			30_000,
			"NX",
		);
	});

	it("returns null when another worker already owns the lock", async () => {
		redisMock.set.mockResolvedValue(null);

		const lock = await acquireMonitorLock("monitor-1");

		expect(lock).toBeNull();
	});

	it("renews the lock periodically", async () => {
		await acquireMonitorLock("monitor-1");

		await vi.advanceTimersByTimeAsync(10_000);

		expect(redisMock.eval).toHaveBeenCalledWith(
			expect.stringContaining("PEXPIRE"),
			1,
			"pulsewatch:monitor-lock:monitor-1",
			"test-lock-token",
			"30000",
		);
	});

	it("does not start overlapping renewal requests", async () => {
		let resolveRenewal!: (value: number) => void;

		redisMock.eval.mockImplementationOnce(
			() =>
				new Promise<number>((resolve) => {
					resolveRenewal = resolve;
				}),
		);

		const lock = await acquireMonitorLock("monitor-1");

		await vi.advanceTimersByTimeAsync(10_000);

		expect(redisMock.eval).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(30_000);

		expect(redisMock.eval).toHaveBeenCalledTimes(1);

		resolveRenewal(1);
		await vi.advanceTimersByTimeAsync(0);

		await vi.advanceTimersByTimeAsync(9_999);

		expect(redisMock.eval).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(1);

		expect(redisMock.eval).toHaveBeenCalledTimes(2);
		expect(lock!.isLost()).toBe(false);

		await lock!.release();
	});

	it("does not schedule another renewal when released during a pending renewal", async () => {
		let resolveRenewal!: (value: number) => void;

		redisMock.eval.mockImplementationOnce(
			() =>
				new Promise<number>((resolve) => {
					resolveRenewal = resolve;
				}),
		);

		const lock = await acquireMonitorLock("monitor-1");

		await vi.advanceTimersByTimeAsync(10_000);

		expect(redisMock.eval).toHaveBeenCalledTimes(1);

		await lock!.release();

		expect(redisMock.eval).toHaveBeenCalledTimes(2);

		resolveRenewal(1);
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(30_000);

		expect(redisMock.eval).toHaveBeenCalledTimes(2);
		expect(lock!.isLost()).toBe(false);
	});

	it("confirms ownership when the token matches", async () => {
		const lock = await acquireMonitorLock("monitor-1");

		await expect(lock!.assertOwned()).resolves.toBe(true);
		expect(lock!.isLost()).toBe(false);
	});

	it("marks the lock as lost when another worker owns it", async () => {
		redisMock.get.mockResolvedValue("different-token");

		const lock = await acquireMonitorLock("monitor-1");

		await expect(lock!.assertOwned()).resolves.toBe(false);
		expect(lock!.isLost()).toBe(true);
	});

	it("releases the lock using the token-safe Lua script", async () => {
		const lock = await acquireMonitorLock("monitor-1");

		await lock!.release();

		expect(redisMock.eval).toHaveBeenCalledWith(
			expect.stringContaining("redis.call"),
			1,
			"pulsewatch:monitor-lock:monitor-1",
			"test-lock-token",
		);
	});

	it("does not release the same lock twice", async () => {
		const lock = await acquireMonitorLock("monitor-1");

		await lock!.release();
		redisMock.eval.mockClear();

		await lock!.release();

		expect(redisMock.eval).not.toHaveBeenCalled();
	});

	it("marks the lock as lost when renewal fails", async () => {
		const lock = await acquireMonitorLock("monitor-1");

		redisMock.eval.mockRejectedValueOnce(new Error("Redis unavailable"));

		await vi.advanceTimersByTimeAsync(10_000);

		expect(lock!.isLost()).toBe(true);
	});

	it("marks the lock as lost when ownership verification fails", async () => {
		const lock = await acquireMonitorLock("monitor-1");

		redisMock.get.mockRejectedValueOnce(new Error("Redis unavailable"));

		await expect(lock!.assertOwned()).resolves.toBe(false);
		expect(lock!.isLost()).toBe(true);
	});

	it("does not renew a lock after it has been released", async () => {
		const lock = await acquireMonitorLock("monitor-1");

		await lock!.release();
		redisMock.eval.mockClear();

		await vi.advanceTimersByTimeAsync(10_000);

		expect(redisMock.eval).not.toHaveBeenCalled();
	});

	it("emits acquisition-start diagnostics including Redis status", async () => {
		redisMock.status = "ready";

		await acquireMonitorLock("monitor-1");

		expect(logger.info).toHaveBeenCalledWith(
			expect.objectContaining({
				component: "monitor-lock",
				event: "monitor.lock.acquire.started",
				monitorId: "monitor-1",
				redisStatus: "ready",
				redisReady: true,
			}),
		);
	});

	it("emits acquisition-failure diagnostics at stage redis_set and rethrows original error", async () => {
		const redisError = new Error("Connection is closed.");
		redisMock.status = "end";
		redisMock.set.mockRejectedValueOnce(redisError);

		await expect(acquireMonitorLock("monitor-1")).rejects.toBe(redisError);

		expect(logger.info).toHaveBeenCalledWith(
			expect.objectContaining({
				event: "monitor.lock.acquire.started",
				monitorId: "monitor-1",
				redisStatus: "end",
				redisReady: false,
			}),
		);

		expect(logger.error).toHaveBeenCalledWith(
			expect.objectContaining({
				component: "monitor-lock",
				event: "monitor.lock.acquire_failed",
				stage: "redis_set",
				monitorId: "monitor-1",
				redisStatus: "end",
				redisReady: false,
				error: redisError,
			}),
		);
	});

	it("propagates Redis errors when acquiring a lock fails", async () => {
		redisMock.set.mockRejectedValueOnce(new Error("Redis connection lost"));

		await expect(acquireMonitorLock("monitor-1")).rejects.toThrow(
			"Redis connection lost",
		);
	});
});
