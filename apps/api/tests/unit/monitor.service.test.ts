import { beforeEach, describe, expect, it, vi } from "vitest";

const {
	prismaMock,
	validateMonitorUrlMock,
	scheduleMonitorCheckMock,
	unscheduleMonitorCheckMock,
} = vi.hoisted(() => ({
	prismaMock: {
		$transaction: vi.fn(),
		monitor: {
			create: vi.fn(),
			findMany: vi.fn(),
			count: vi.fn(),
			findFirst: vi.fn(),
			updateMany: vi.fn(),
			deleteMany: vi.fn(),
		},
	},
	validateMonitorUrlMock: vi.fn(),
	scheduleMonitorCheckMock: vi.fn(),
	unscheduleMonitorCheckMock: vi.fn(),
}));

vi.mock("../../src/config/database", () => ({
	prisma: prismaMock,
}));

vi.mock("../../src/modules/monitors/monitor-url", () => ({
	validateMonitorUrl: validateMonitorUrlMock,
}));

vi.mock("../../src/queues/monitor-scheduler", () => ({
	scheduleMonitorCheck: scheduleMonitorCheckMock,
	unscheduleMonitorCheck: unscheduleMonitorCheckMock,
}));

import {
	MonitorError,
	createMonitor,
	deleteMonitor,
	getMonitor,
	getMonitors,
	pauseMonitor,
	resumeMonitor,
	updateMonitor,
} from "../../src/modules/monitors/monitor.service";

const userId = "user-1";
const monitorId = "monitor-1";

const storedMonitor = {
	id: monitorId,
	userId,
	name: "API Health",
	url: "https://example.com/health",
	method: "GET" as const,
	intervalSeconds: 60,
	timeoutMs: 5000,
	failureThreshold: 3,
	recoveryThreshold: 2,
	status: "UNKNOWN",
	enabled: true,
	checkGeneration: 1n,
	lastCheckedAt: null,
	nextCheckAt: new Date("2026-01-01T00:00:00.000Z"),
	createdAt: new Date("2026-01-01T00:00:00.000Z"),
};

describe("Monitor service", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		validateMonitorUrlMock.mockResolvedValue("https://example.com/health");
		scheduleMonitorCheckMock.mockResolvedValue(undefined);
		unscheduleMonitorCheckMock.mockResolvedValue(undefined);
		prismaMock.$transaction.mockImplementation(
			async (queries: Promise<unknown>[]) => Promise.all(queries),
		);
	});

	it("creates a monitor, strips checkGeneration, and schedules recurring checks", async () => {
		prismaMock.monitor.create.mockResolvedValue(storedMonitor);

		const created = await createMonitor(userId, {
			name: "API Health",
			url: "https://example.com/health",
			method: "GET",
			intervalSeconds: 60,
			timeoutMs: 5000,
			failureThreshold: 3,
			recoveryThreshold: 2,
		});

		expect(validateMonitorUrlMock).toHaveBeenCalledWith(
			"https://example.com/health",
		);
		expect(scheduleMonitorCheckMock).toHaveBeenCalledWith(monitorId, 60);
		expect(created).not.toHaveProperty("checkGeneration");
		expect(created.id).toBe(monitorId);
	});

	it("rejects monitor creation with MonitorError(400) when URL validation fails", async () => {
		validateMonitorUrlMock.mockRejectedValue(
			new Error("PRIVATE_IP_NOT_ALLOWED"),
		);

		await expect(
			createMonitor(userId, {
				name: "Internal",
				url: "http://127.0.0.1",
				method: "GET",
				intervalSeconds: 60,
				timeoutMs: 5000,
				failureThreshold: 3,
				recoveryThreshold: 2,
			}),
		).rejects.toMatchObject({
			name: "MonitorError",
			message: "PRIVATE_IP_NOT_ALLOWED",
			statusCode: 400,
		});

		expect(prismaMock.monitor.create).not.toHaveBeenCalled();
	});

	it("returns paginated monitors scoped to userId", async () => {
		prismaMock.monitor.findMany.mockResolvedValue([storedMonitor]);
		prismaMock.monitor.count.mockResolvedValue(1);

		const result = await getMonitors(userId, 1, 20);

		expect(prismaMock.monitor.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { userId },
				skip: 0,
				take: 20,
			}),
		);
		expect(result.monitors).toHaveLength(1);
		expect(result.monitors[0]).not.toHaveProperty("checkGeneration");
		expect(result.pagination.total).toBe(1);
	});

	it("throws MONITOR_NOT_FOUND (404) when monitor does not exist or belongs to another user", async () => {
		prismaMock.monitor.findFirst.mockResolvedValue(null);

		await expect(getMonitor("other-user", monitorId)).rejects.toEqual(
			new MonitorError("MONITOR_NOT_FOUND", 404),
		);
	});

	it("validates updated URL and reschedules when intervalSeconds changes", async () => {
		validateMonitorUrlMock.mockResolvedValue("https://example.com/v2");
		prismaMock.monitor.updateMany.mockResolvedValue({ count: 1 });
		prismaMock.monitor.findFirst.mockResolvedValue({
			...storedMonitor,
			url: "https://example.com/v2",
			intervalSeconds: 120,
		});

		const updated = await updateMonitor(userId, monitorId, {
			url: "https://example.com/v2",
			intervalSeconds: 120,
		});

		expect(validateMonitorUrlMock).toHaveBeenCalledWith(
			"https://example.com/v2",
		);
		expect(scheduleMonitorCheckMock).toHaveBeenCalledWith(monitorId, 120);
		expect(updated.intervalSeconds).toBe(120);
	});

	it("throws 404 when updating a missing or unowned monitor", async () => {
		prismaMock.monitor.updateMany.mockResolvedValue({ count: 0 });

		await expect(
			updateMonitor("other-user", monitorId, { name: "Hijack" }),
		).rejects.toMatchObject({
			message: "MONITOR_NOT_FOUND",
			statusCode: 404,
		});
	});

	it("deletes an owned monitor and unschedules its job", async () => {
		prismaMock.monitor.deleteMany.mockResolvedValue({ count: 1 });

		const result = await deleteMonitor(userId, monitorId);

		expect(result).toEqual({ deleted: true });
		expect(unscheduleMonitorCheckMock).toHaveBeenCalledWith(monitorId);
	});

	it("throws 404 when deleting a missing or unowned monitor", async () => {
		prismaMock.monitor.deleteMany.mockResolvedValue({ count: 0 });

		await expect(
			deleteMonitor("other-user", monitorId),
		).rejects.toMatchObject({
			message: "MONITOR_NOT_FOUND",
			statusCode: 404,
		});
		expect(unscheduleMonitorCheckMock).not.toHaveBeenCalled();
	});

	it("pauses and resumes an owned monitor", async () => {
		prismaMock.monitor.updateMany.mockResolvedValue({ count: 1 });
		prismaMock.monitor.findFirst.mockResolvedValueOnce({
			...storedMonitor,
			enabled: false,
			status: "PAUSED",
		});

		const paused = await pauseMonitor(userId, monitorId);
		expect(paused.status).toBe("PAUSED");
		expect(unscheduleMonitorCheckMock).toHaveBeenCalledWith(monitorId);

		prismaMock.monitor.findFirst.mockResolvedValueOnce({
			...storedMonitor,
			enabled: true,
			status: "UNKNOWN",
		});
		const resumed = await resumeMonitor(userId, monitorId);
		expect(resumed.enabled).toBe(true);
		expect(scheduleMonitorCheckMock).toHaveBeenCalledWith(monitorId, 60);
	});
});
