import { EventEmitter } from "node:events";
import http from "node:http";
import https from "node:https";
import { lookup } from "node:dns/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:dns/promises", () => ({
	lookup: vi.fn(),
}));

const { prismaMock, enqueueNotificationMock, txMock, acquireMonitorLockMock } =
	vi.hoisted(() => {
		const tx = {
			$queryRaw: vi.fn(),
			monitor: {
				findFirst: vi.fn(),
				update: vi.fn(),
			},
			checkResult: {
				create: vi.fn(),
				findMany: vi.fn(),
			},
			incident: {
				findFirst: vi.fn(),
				create: vi.fn(),
				update: vi.fn(),
			},
			user: {
				findUnique: vi.fn(),
			},
			notification: {
				create: vi.fn(),
			},
		};

		return {
			txMock: tx,
			prismaMock: {
				monitor: {
					findUnique: vi.fn(),
				},
				$transaction: vi.fn(),
			},
			enqueueNotificationMock: vi.fn(),
			acquireMonitorLockMock: vi.fn(),
		};
	});
vi.mock("../../src/workers/monitor-lock", () => ({
	acquireMonitorLock: acquireMonitorLockMock,
}));

vi.mock("../../src/config/database", () => ({
	prisma: prismaMock,
}));
vi.mock("../../src/queues/notification-scheduler", () => ({
	enqueueNotification: enqueueNotificationMock,
}));
import {
	performHttpCheck,
	processMonitorCheck,
} from "../../src/workers/monitor.processor";

const mockedLookup = vi.mocked(lookup);

const monitor = {
	id: "monitor-123",
	userId: "user-123",
	name: "Test Website",
	url: "https://example.com",
	method: "GET" as const,
	timeoutMs: 5000,
	intervalSeconds: 60,
	failureThreshold: 2,
	recoveryThreshold: 2,
	status: "UP",
	enabled: true,
	checkGeneration: 1n,
};
acquireMonitorLockMock.mockResolvedValue({
	isLost: () => false,
	assertOwned: vi.fn().mockResolvedValue(true),
	release: vi.fn().mockResolvedValue(undefined),
});

describe("processMonitorCheck", () => {
	let transactionOptions: Array<{
		maxWait?: number;
		timeout?: number;
	}>;
	beforeEach(() => {
		vi.clearAllMocks();

		prismaMock.monitor.findUnique.mockResolvedValue(monitor);

		transactionOptions = [];

		prismaMock.$transaction.mockImplementation(
			async (
				callback: (tx: typeof txMock) => Promise<unknown>,
				options?: { maxWait?: number; timeout?: number },
			) => {
				transactionOptions.push(options ?? {});
				return callback(txMock);
			},
		);

		txMock.$queryRaw
			.mockReset()
			.mockResolvedValueOnce([{ check_generation: 1n }])
			.mockResolvedValueOnce([{ id: monitor.id }]);
		txMock.monitor.findFirst.mockResolvedValue(monitor);
		txMock.monitor.update.mockResolvedValue({});
		txMock.checkResult.create.mockResolvedValue({});
		txMock.checkResult.findMany.mockResolvedValue([{ success: true }]);
		txMock.incident.findFirst.mockResolvedValue(null);
		txMock.incident.create.mockResolvedValue({ id: "incident-123" });
		txMock.incident.update.mockResolvedValue({});
		txMock.user.findUnique.mockResolvedValue({
			email: "test@example.com",
		});
		txMock.notification.create.mockResolvedValue({
			id: "notification-123",
		});

		enqueueNotificationMock.mockResolvedValue(undefined);
	});
	it("uses bounded options for both database transactions", async () => {
		const checkHttp = vi.fn().mockResolvedValue({
			success: true,
			statusCode: 200,
			latencyMs: 50,
			errorMessage: null,
		});

		await processMonitorCheck({ monitorId: monitor.id }, checkHttp);

		expect(transactionOptions).toHaveLength(2);

		expect(transactionOptions).toEqual([
			{ maxWait: 5000, timeout: 10000 },
			{ maxWait: 5000, timeout: 10000 },
		]);
	});
	it("skips a cloud check when the monitor is not due yet", async () => {
		const releaseMock = vi.fn().mockResolvedValue(undefined);

		acquireMonitorLockMock.mockResolvedValueOnce({
			isLost: () => false,
			assertOwned: vi.fn().mockResolvedValue(true),
			release: releaseMock,
		});

		prismaMock.monitor.findUnique.mockResolvedValueOnce({
			...monitor,
			nextCheckAt: new Date(Date.now() + 60_000),
		});

		const checkHttp = vi.fn();

		await processMonitorCheck({ monitorId: monitor.id }, checkHttp, {
			onlyIfDue: true,
		});

		expect(checkHttp).not.toHaveBeenCalled();
		expect(txMock.$queryRaw).not.toHaveBeenCalled();
		expect(txMock.checkResult.create).not.toHaveBeenCalled();
		expect(releaseMock).toHaveBeenCalledOnce();
	});

	it("marks a monitor UP after a successful check", async () => {
		await processMonitorCheck(
			{ monitorId: monitor.id },
			vi.fn().mockResolvedValue({
				success: true,
				statusCode: 200,
				latencyMs: 120,
				errorMessage: null,
			}),
		);

		expect(txMock.checkResult.create).toHaveBeenCalled();

		expect(txMock.monitor.update).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					status: "UP",
				}),
			}),
		);

		expect(txMock.incident.create).not.toHaveBeenCalled();
	});

	it("creates an incident when the failure threshold is reached", async () => {
		txMock.monitor.findFirst.mockResolvedValue({
			...monitor,
			status: "UP",
		});

		txMock.checkResult.findMany.mockResolvedValue([
			{ success: false },
			{ success: false },
		]);

		await processMonitorCheck(
			{ monitorId: monitor.id },
			vi.fn().mockResolvedValue({
				success: false,
				statusCode: 500,
				latencyMs: 200,
				errorMessage: "HTTP 500",
			}),
		);

		expect(txMock.monitor.update).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					status: "DOWN",
				}),
			}),
		);

		expect(txMock.incident.create).toHaveBeenCalled();

		expect(txMock.notification.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					eventType: "INCIDENT_OPENED",
					status: "PENDING",
				}),
			}),
		);

		expect(enqueueNotificationMock).toHaveBeenCalledWith(
			"notification-123",
		);
	});

	it("does not resolve an incident before the recovery threshold is reached", async () => {
		txMock.monitor.findFirst.mockResolvedValue({
			...monitor,
			status: "DOWN",
			recoveryThreshold: 2,
		});

		txMock.checkResult.findMany.mockResolvedValue([{ success: true }]);

		txMock.incident.findFirst.mockResolvedValue({
			id: "incident-123",
			status: "OPEN",
		});

		await processMonitorCheck(
			{ monitorId: monitor.id },
			vi.fn().mockResolvedValue({
				success: true,
				statusCode: 200,
				latencyMs: 100,
				errorMessage: null,
			}),
		);

		expect(txMock.monitor.update).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					status: "DOWN",
				}),
			}),
		);

		expect(txMock.incident.update).not.toHaveBeenCalled();
		expect(txMock.notification.create).not.toHaveBeenCalled();
		expect(enqueueNotificationMock).not.toHaveBeenCalled();
	});
	it("resolves an incident when a DOWN monitor recovers", async () => {
		const downMonitor = {
			...monitor,
			status: "DOWN",
		};

		txMock.monitor.findFirst.mockResolvedValue(downMonitor);

		txMock.checkResult.findMany.mockResolvedValue([
			{ success: true },
			{ success: true },
		]);

		txMock.incident.findFirst.mockResolvedValue({
			id: "incident-123",
			status: "OPEN",
		});

		await processMonitorCheck(
			{ monitorId: monitor.id },
			vi.fn().mockResolvedValue({
				success: true,
				statusCode: 200,
				latencyMs: 100,
				errorMessage: null,
			}),
		);

		expect(txMock.monitor.update).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					status: "UP",
				}),
			}),
		);

		expect(txMock.incident.update).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: "incident-123" },
				data: expect.objectContaining({
					status: "RESOLVED",
				}),
			}),
		);

		expect(txMock.notification.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					eventType: "INCIDENT_RESOLVED",
					status: "PENDING",
				}),
			}),
		);

		expect(enqueueNotificationMock).toHaveBeenCalledWith(
			"notification-123",
		);
	});

	it("increments the existing incident failure count without creating a duplicate", async () => {
		txMock.monitor.findFirst.mockResolvedValue(monitor);

		txMock.checkResult.findMany.mockResolvedValue([
			{ success: false },
			{ success: false },
		]);

		txMock.incident.findFirst.mockResolvedValue({
			id: "incident-123",
			status: "OPEN",
			failureCount: 2,
		});

		await processMonitorCheck(
			{ monitorId: monitor.id },
			vi.fn().mockResolvedValue({
				success: false,
				statusCode: 500,
				latencyMs: 200,
				errorMessage: "HTTP 500",
			}),
		);

		expect(txMock.incident.update).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: "incident-123" },
				data: {
					failureCount: {
						increment: 1,
					},
				},
			}),
		);

		expect(txMock.incident.create).not.toHaveBeenCalled();
	});

	it("skips a check when another worker already holds the monitor lock", async () => {
		acquireMonitorLockMock.mockResolvedValueOnce(null);

		const checkHttp = vi.fn();

		await processMonitorCheck({ monitorId: monitor.id }, checkHttp);

		expect(checkHttp).not.toHaveBeenCalled();
		expect(prismaMock.monitor.findUnique).not.toHaveBeenCalled();
		expect(txMock.checkResult.create).not.toHaveBeenCalled();
		expect(txMock.monitor.update).not.toHaveBeenCalled();
	});
	it("discards a result when a newer check generation exists", async () => {
		txMock.$queryRaw
			.mockReset()
			.mockResolvedValueOnce([{ check_generation: 1n }])
			.mockResolvedValueOnce([{ id: monitor.id }]);

		txMock.monitor.findFirst.mockResolvedValueOnce({
			...monitor,
			checkGeneration: 2n,
		});

		const checkHttp = vi.fn().mockResolvedValue({
			success: true,
			statusCode: 200,
			latencyMs: 100,
			errorMessage: null,
		});

		await processMonitorCheck({ monitorId: monitor.id }, checkHttp);

		expect(checkHttp).toHaveBeenCalledOnce();

		// The stale result must not enter check history.
		expect(txMock.checkResult.create).not.toHaveBeenCalled();

		// It must not change monitor state or incidents.
		expect(txMock.monitor.update).not.toHaveBeenCalled();
		expect(txMock.incident.create).not.toHaveBeenCalled();
		expect(txMock.incident.update).not.toHaveBeenCalled();

		// It must not create or enqueue notifications.
		expect(txMock.notification.create).not.toHaveBeenCalled();
		expect(enqueueNotificationMock).not.toHaveBeenCalled();
	});
	it("does not create an incident from a stale failed check", async () => {
		txMock.$queryRaw
			.mockReset()
			.mockResolvedValueOnce([{ check_generation: 1n }])
			.mockResolvedValueOnce([{ id: monitor.id }]);

		txMock.monitor.findFirst.mockResolvedValueOnce({
			...monitor,
			checkGeneration: 2n,
			status: "UP",
		});

		const checkHttp = vi.fn().mockResolvedValue({
			success: false,
			statusCode: 500,
			latencyMs: 200,
			errorMessage: "HTTP 500",
		});

		await processMonitorCheck({ monitorId: monitor.id }, checkHttp);

		expect(txMock.checkResult.create).not.toHaveBeenCalled();
		expect(txMock.monitor.update).not.toHaveBeenCalled();
		expect(txMock.incident.create).not.toHaveBeenCalled();
		expect(txMock.incident.update).not.toHaveBeenCalled();
		expect(txMock.notification.create).not.toHaveBeenCalled();
		expect(enqueueNotificationMock).not.toHaveBeenCalled();
	});

	it("does not resolve an incident from a stale successful check", async () => {
		txMock.$queryRaw
			.mockReset()
			.mockResolvedValueOnce([{ check_generation: 1n }])
			.mockResolvedValueOnce([{ id: monitor.id }]);

		txMock.monitor.findFirst.mockResolvedValueOnce({
			...monitor,
			checkGeneration: 2n,
			status: "DOWN",
		});

		txMock.incident.findFirst.mockResolvedValueOnce({
			id: "incident-123",
			status: "OPEN",
		});

		const checkHttp = vi.fn().mockResolvedValue({
			success: true,
			statusCode: 200,
			latencyMs: 100,
			errorMessage: null,
		});

		await processMonitorCheck({ monitorId: monitor.id }, checkHttp);

		expect(txMock.checkResult.create).not.toHaveBeenCalled();
		expect(txMock.monitor.update).not.toHaveBeenCalled();
		expect(txMock.incident.update).not.toHaveBeenCalled();
		expect(txMock.notification.create).not.toHaveBeenCalled();
		expect(enqueueNotificationMock).not.toHaveBeenCalled();
	});

	it("discards the HTTP result when the lock is lost during the check", async () => {
		const assertOwnedMock = vi
			.fn()
			.mockResolvedValueOnce(true)
			.mockResolvedValueOnce(false);

		const releaseMock = vi.fn().mockResolvedValue(undefined);

		acquireMonitorLockMock.mockResolvedValueOnce({
			isLost: () => true,
			assertOwned: assertOwnedMock,
			release: releaseMock,
		});

		const checkHttp = vi.fn().mockResolvedValue({
			success: true,
			statusCode: 200,
			latencyMs: 100,
			errorMessage: null,
		});

		await processMonitorCheck({ monitorId: monitor.id }, checkHttp);

		expect(checkHttp).toHaveBeenCalledOnce();
		expect(assertOwnedMock).toHaveBeenCalledTimes(2);
		expect(txMock.checkResult.create).not.toHaveBeenCalled();
		expect(txMock.monitor.update).not.toHaveBeenCalled();
		expect(txMock.incident.create).not.toHaveBeenCalled();
		expect(releaseMock).toHaveBeenCalledOnce();
	});

	it("logs a lock release failure without failing the processor", async () => {
		const releaseMock = vi
			.fn()
			.mockRejectedValueOnce(new Error("Redis unavailable"));

		const errorSpy = vi
			.spyOn(console, "error")
			.mockImplementation(() => {});

		acquireMonitorLockMock.mockResolvedValueOnce({
			isLost: () => false,
			assertOwned: vi.fn().mockResolvedValue(true),
			release: releaseMock,
		});

		const checkHttp = vi.fn().mockResolvedValue({
			success: true,
			statusCode: 200,
			latencyMs: 100,
			errorMessage: null,
		});

		await expect(
			processMonitorCheck({ monitorId: monitor.id }, checkHttp),
		).resolves.toBeUndefined();

		expect(releaseMock).toHaveBeenCalledOnce();
		expect(errorSpy).toHaveBeenCalledOnce();
		const logged = JSON.parse(String(errorSpy.mock.calls[0][0]));
		expect(logged).toMatchObject({
			level: "error",
			component: "monitor",
			event: "monitor.lock.release_failed",
			monitorId: monitor.id,
			errorName: "Error",
			errorMessage: "Redis unavailable",
		});

		expect(txMock.checkResult.create).toHaveBeenCalledOnce();

		errorSpy.mockRestore();
	});

	it("prevents simultaneous executions from processing the same monitor", async () => {
		let signalHttpStarted!: () => void;
		let finishHttpCheck!: (result: {
			success: boolean;
			statusCode: number;
			latencyMs: number;
			errorMessage: string | null;
		}) => void;

		const httpStarted = new Promise<void>((resolve) => {
			signalHttpStarted = resolve;
		});

		const httpGate = new Promise<{
			success: boolean;
			statusCode: number;
			latencyMs: number;
			errorMessage: string | null;
		}>((resolve) => {
			finishHttpCheck = resolve;
		});

		const releaseMock = vi.fn().mockResolvedValue(undefined);

		acquireMonitorLockMock
			.mockResolvedValueOnce({
				isLost: () => false,
				assertOwned: vi.fn().mockResolvedValue(true),
				release: releaseMock,
			})
			.mockResolvedValueOnce(null);

		const firstHttpCheck = vi.fn(() => {
			signalHttpStarted();
			return httpGate;
		});

		const secondHttpCheck = vi.fn();

		// Start the first execution and hold it during its HTTP check.
		const firstExecution = processMonitorCheck(
			{ monitorId: monitor.id },
			firstHttpCheck,
		);

		await httpStarted;

		// The second execution must be rejected while the first holds the lock.
		await processMonitorCheck({ monitorId: monitor.id }, secondHttpCheck);

		expect(secondHttpCheck).not.toHaveBeenCalled();
		expect(txMock.checkResult.create).not.toHaveBeenCalled();

		// Allow the first execution to finish.
		finishHttpCheck({
			success: true,
			statusCode: 200,
			latencyMs: 100,
			errorMessage: null,
		});

		await firstExecution;

		expect(firstHttpCheck).toHaveBeenCalledOnce();
		expect(secondHttpCheck).not.toHaveBeenCalled();
		expect(txMock.checkResult.create).toHaveBeenCalledOnce();
		expect(txMock.monitor.update).toHaveBeenCalledOnce();
		expect(releaseMock).toHaveBeenCalledOnce();
	});
});

function createMockTransport(
        statusCode: number,
        headers: Record<string, string> = {},
        bodyChunks: Buffer[] = [],
) {
        const capturedOptions: https.RequestOptions[] = [];
        let responseMock:
                | (http.IncomingMessage & {
                        destroy: ReturnType<typeof vi.fn>;
                  })
                | undefined;

        const spyImplementation = (
                options: https.RequestOptions,
                callback?: (res: http.IncomingMessage) => void,
        ) => {
                capturedOptions.push(options);

                const req = new EventEmitter() as http.ClientRequest;

                req.end = (() => {
                        const res = new EventEmitter() as http.IncomingMessage & {
                                destroy: ReturnType<typeof vi.fn>;
                        };

                        let destroyed = false;

                        res.statusCode = statusCode;
                        res.headers = headers;
                        res.destroy = vi.fn(() => {
                                destroyed = true;
                                return res;
                        });

                        responseMock = res;
                        callback?.(res);

                        queueMicrotask(() => {
                                for (const chunk of bodyChunks) {
                                        if (destroyed) break;
                                        res.emit("data", chunk);
                                }

                                if (!destroyed) {
                                        res.emit("end");
                                }
                        });

                        return req;
                }) as unknown as http.ClientRequest["end"];

                req.destroy = (() => req) as unknown as http.ClientRequest["destroy"];

                return req;
        };

        return {
                capturedOptions,
                spyImplementation,
                getResponse: () => responseMock,
        };
}

describe("performHttpCheck", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("pins the resolved IP, preserves Host header, sets TLS servername, and prevents a second DNS lookup", async () => {
		mockedLookup.mockResolvedValue([
			{ address: "93.184.216.34", family: 4 },
		]);

		const { capturedOptions, spyImplementation } = createMockTransport(200);
		const httpsSpy = vi
			.spyOn(https, "request")
			.mockImplementation(
				spyImplementation as unknown as typeof https.request,
			);

		const result = await performHttpCheck(
			"https://example.com:8443/health?ok=1",
			"GET",
			5000,
		);

		expect(result.success).toBe(true);
		expect(result.statusCode).toBe(200);
		expect(result.errorMessage).toBeNull();

		expect(mockedLookup).toHaveBeenCalledTimes(1);
		expect(mockedLookup).toHaveBeenCalledWith("example.com", {
			all: true,
			verbatim: true,
		});
		expect(httpsSpy).toHaveBeenCalledTimes(1);

		const opts = capturedOptions[0];
		expect(opts.hostname).toBe("93.184.216.34");
		expect(opts.family).toBe(4);
		expect(opts.port).toBe(8443);
		expect(opts.path).toBe("/health?ok=1");
		expect(opts.headers).toEqual(
			expect.objectContaining({
				Host: "example.com:8443",
			}),
		);
		expect(opts.servername).toBe("example.com");
		expect(opts.rejectUnauthorized).toBe(true);
		expect(opts.agent).toBe(false);
		expect(typeof opts.lookup).toBe("function");

		// Verify custom lookup returns the pinned IP without calling dns.lookup again.
		const singleLookupCb = vi.fn();
		(opts.lookup as Function)("example.com", singleLookupCb);
		expect(singleLookupCb).toHaveBeenCalledWith(null, "93.184.216.34", 4);

		const allLookupCb = vi.fn();
		(opts.lookup as Function)("example.com", { all: true }, allLookupCb);
		expect(allLookupCb).toHaveBeenCalledWith(null, [
			{ address: "93.184.216.34", family: 4 },
		]);
		expect(() => (opts.lookup as Function)("example.com", {})).toThrow(
			"Pinned DNS lookup requires a callback function",
		);
		expect(mockedLookup).toHaveBeenCalledTimes(1);
	});

	it("omits TLS servername when connecting directly to a public IP literal", async () => {
		const { capturedOptions, spyImplementation } = createMockTransport(200);
		vi.spyOn(https, "request").mockImplementation(
			spyImplementation as unknown as typeof https.request,
		);

		const result = await performHttpCheck(
			"https://[2606:4700:4700::1111]/",
			"HEAD",
			5000,
		);

		expect(result.success).toBe(true);
		expect(mockedLookup).not.toHaveBeenCalled();

		const opts = capturedOptions[0];
		expect(opts.hostname).toBe("2606:4700:4700::1111");
		expect(opts.family).toBe(6);
		expect(opts.servername).toBeUndefined();
		expect(opts.rejectUnauthorized).toBe(true);
	});

	it.each([301, 302, 307, 308])(
		"does not follow redirects and marks HTTP %i as unsuccessful",
		async (redirectStatus) => {
			mockedLookup.mockResolvedValue([
				{ address: "93.184.216.34", family: 4 },
			]);

			const { spyImplementation } = createMockTransport(redirectStatus, {
				location: "http://127.0.0.1/admin",
			});
			const httpSpy = vi
				.spyOn(http, "request")
				.mockImplementation(
					spyImplementation as unknown as typeof http.request,
				);

			const result = await performHttpCheck(
				"http://example.com/",
				"GET",
				5000,
			);

			expect(httpSpy).toHaveBeenCalledTimes(1);
			expect(result.success).toBe(false);
			expect(result.statusCode).toBe(redirectStatus);
			expect(result.errorMessage).toBe(`HTTP ${redirectStatus}`);
		},
	);

	it.each([
		"http://localhost/admin",
		"http://metadata.google.internal/computeMetadata/v1/",
		"http://router.home",
		"http://nas.lan",
		"http://redis",
		"http://127.0.0.1",
		"http://169.254.169.254/latest/meta-data/",
		"http://[::1]",
		"http://[::ffff:127.0.0.1]",
	])("blocks SSRF target %s before making an HTTP request", async (url) => {
		const httpSpy = vi.spyOn(http, "request");
		const httpsSpy = vi.spyOn(https, "request");

		const result = await performHttpCheck(url, "GET", 5000);

		expect(result.success).toBe(false);
		expect(result.statusCode).toBeNull();
		expect(httpSpy).not.toHaveBeenCalled();
		expect(httpsSpy).not.toHaveBeenCalled();
		expect(mockedLookup).not.toHaveBeenCalled();
	});

	it("rejects mixed public/private DNS results before making an HTTP request", async () => {
		mockedLookup.mockResolvedValue([
			{ address: "93.184.216.34", family: 4 },
			{ address: "10.0.0.5", family: 4 },
		]);

		const httpsSpy = vi.spyOn(https, "request");

		const result = await performHttpCheck(
			"https://example.com/",
			"GET",
			5000,
		);

		expect(result.success).toBe(false);
		expect(result.statusCode).toBeNull();
		expect(result.errorMessage).toBe("PRIVATE_IP_NOT_ALLOWED");
		expect(httpsSpy).not.toHaveBeenCalled();
	});

	it.each([404, 500, 503])(
		"marks HTTP %i response as unsuccessful with errorMessage",
		async (statusCode) => {
			mockedLookup.mockResolvedValue([
				{ address: "93.184.216.34", family: 4 },
			]);

			const { spyImplementation } = createMockTransport(statusCode);
			vi.spyOn(https, "request").mockImplementation(
				spyImplementation as unknown as typeof https.request,
			);

			const result = await performHttpCheck(
				"https://example.com/",
				"GET",
				5000,
			);

			expect(result.success).toBe(false);
			expect(result.statusCode).toBe(statusCode);
			expect(result.errorMessage).toBe(`HTTP ${statusCode}`);
		},
	);
it("rejects and destroys responses exceeding the body size limit", async () => {
        mockedLookup.mockResolvedValue([
                { address: "93.184.216.34", family: 4 },
        ]);

        const oversizedBody = Buffer.alloc(64 * 1024 + 1);

        const { spyImplementation, getResponse } = createMockTransport(
                200,
                {},
                [oversizedBody],
        );

        vi.spyOn(https, "request").mockImplementation(
                spyImplementation as unknown as typeof https.request,
        );

        const result = await performHttpCheck(
                "https://example.com/",
                "GET",
                5000,
        );

        expect(result.success).toBe(false);
        expect(result.statusCode).toBeNull();
        expect(result.errorMessage).toBe(
                "Response body exceeds 65536 bytes",
        );
        expect(getResponse()?.destroy).toHaveBeenCalledOnce();
});

	it("returns timeout error when request exceeds timeoutMs", async () => {
		vi.useFakeTimers();
		mockedLookup.mockResolvedValue([
			{ address: "93.184.216.34", family: 4 },
		]);

		vi.spyOn(https, "request").mockImplementation((() => {
			const req = new EventEmitter() as http.ClientRequest;
			req.end = (() => req) as unknown as http.ClientRequest["end"];
			req.destroy = ((err?: Error) => {
				if (err) {
					req.emit("error", err);
				}
				return req;
			}) as unknown as http.ClientRequest["destroy"];
			return req;
		}) as unknown as typeof https.request);

		const checkPromise = performHttpCheck(
			"https://example.com/",
			"GET",
			1000,
		);

		await vi.advanceTimersByTimeAsync(1000);
		const result = await checkPromise;

		expect(result.success).toBe(false);
		expect(result.statusCode).toBeNull();
		expect(result.errorMessage).toBe("Request timed out");

		vi.useRealTimers();
	});
});

it("rejects and destroys responses exceeding the body size limit", async () => {
	mockedLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);

	const oversizedBody = Buffer.alloc(64 * 1024 + 1);

	const { spyImplementation, getResponse } = createMockTransport(200, {}, [
		oversizedBody,
	]);

	vi.spyOn(https, "request").mockImplementation(
		spyImplementation as unknown as typeof https.request,
	);

	const result = await performHttpCheck("https://example.com/", "GET", 5000);

	expect(result.success).toBe(false);
	expect(result.statusCode).toBeNull();
	expect(result.errorMessage).toBe("Response body exceeds 65536 bytes");
	expect(getResponse()?.destroy).toHaveBeenCalledOnce();
});

describe("processMonitorCheck edge cases", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("skips HTTP check and releases lock when monitor is disabled", async () => {
		const releaseMock = vi.fn().mockResolvedValue(undefined);
		acquireMonitorLockMock.mockResolvedValueOnce({
			isLost: () => false,
			assertOwned: vi.fn().mockResolvedValue(true),
			release: releaseMock,
		});
		prismaMock.monitor.findUnique.mockResolvedValueOnce({
			...monitor,
			enabled: false,
		});

		const checkHttp = vi.fn();
		await processMonitorCheck({ monitorId: monitor.id }, checkHttp);

		expect(checkHttp).not.toHaveBeenCalled();
		expect(releaseMock).toHaveBeenCalledOnce();
	});

	it("releases lock even when the database transaction throws", async () => {
		const releaseMock = vi.fn().mockResolvedValue(undefined);
		acquireMonitorLockMock.mockResolvedValueOnce({
			isLost: () => false,
			assertOwned: vi.fn().mockResolvedValue(true),
			release: releaseMock,
		});
		prismaMock.monitor.findUnique.mockResolvedValueOnce(monitor);
		prismaMock.$transaction
			.mockImplementationOnce(
				async (cb: (tx: typeof txMock) => Promise<unknown>) =>
					cb(txMock),
			)
			.mockRejectedValueOnce(new Error("DB transaction failed"));
		txMock.$queryRaw.mockResolvedValueOnce([{ check_generation: 1n }]);

		const checkHttp = vi.fn().mockResolvedValue({
			success: true,
			statusCode: 200,
			latencyMs: 50,
			errorMessage: null,
		});

		await expect(
			processMonitorCheck({ monitorId: monitor.id }, checkHttp),
		).rejects.toThrow("DB transaction failed");

		expect(releaseMock).toHaveBeenCalledOnce();
	});
});
