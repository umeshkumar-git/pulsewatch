import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Request, Response, NextFunction } from "express";
import { requestLoggerMiddleware } from "../../src/middleware/request-logger";
import { logger } from "../../src/utils/logger";

vi.mock("../../src/utils/logger", () => ({
	logger: {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	},
}));

describe("requestLoggerMiddleware", () => {
	function createMocks(options?: {
		statusCode?: number;
		route?: string;
		baseUrl?: string;
		requestId?: string;
	}) {
		const handlers: Record<string, () => void> = {};

		const req = {
			method: "GET",
			originalUrl: "/private/secret?token=hidden",
			requestId: options?.requestId ?? "request-123",
			route: options?.route ? { path: options.route } : undefined,
			baseUrl: options?.baseUrl ?? "",
		} as unknown as Request;

		const res = {
			statusCode: options?.statusCode ?? 200,
			writableFinished: false,
			on: vi.fn((event: string, callback: () => void) => {
				handlers[event] = callback;
				return res;
			}),
		} as unknown as Response;

		const next = vi.fn() as unknown as NextFunction;

		return { req, res, next, handlers };
	}

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("logs successful requests at info level", () => {
		const { req, res, next, handlers } = createMocks({
			route: "/monitors",
		});

		requestLoggerMiddleware(req, res, next);
		handlers.finish();

		expect(logger.info).toHaveBeenCalledWith(
			expect.objectContaining({
				component: "http",
				event: "request.completed",
				method: "GET",
				route: "/monitors",
				statusCode: 200,
				requestId: "request-123",
			}),
		);
		expect(next).toHaveBeenCalledOnce();
	});

	it("logs 4xx responses at warn level", () => {
		const { req, res, next, handlers } = createMocks({
			statusCode: 404,
			route: "/monitors",
		});

		requestLoggerMiddleware(req, res, next);
		handlers.finish();

		expect(logger.warn).toHaveBeenCalledWith(
			expect.objectContaining({
				event: "request.completed",
				statusCode: 404,
			}),
		);
		expect(logger.info).not.toHaveBeenCalled();
		expect(logger.error).not.toHaveBeenCalled();
	});

	it("logs 5xx responses at error level", () => {
		const { req, res, next, handlers } = createMocks({
			statusCode: 500,
			route: "/monitors",
		});

		requestLoggerMiddleware(req, res, next);
		handlers.finish();

		expect(logger.error).toHaveBeenCalledWith(
			expect.objectContaining({
				event: "request.completed",
				statusCode: 500,
			}),
		);
	});

	it("logs aborted requests with request.aborted", () => {
		const { req, res, next, handlers } = createMocks({
			route: "/monitors",
		});

		requestLoggerMiddleware(req, res, next);

		Object.defineProperty(res, "writableFinished", {
			value: false,
			configurable: true,
		});

		handlers.close();

		expect(logger.warn).toHaveBeenCalledWith(
			expect.objectContaining({
				event: "request.aborted",
				outcome: "client_aborted",
			}),
		);

		const loggedEvent = vi.mocked(logger.warn).mock.calls[0][0];

		expect(loggedEvent).not.toHaveProperty("statusCode");
		expect(loggedEvent.outcome).toBe("client_aborted");
	});

	it("does not log an aborted request twice", () => {
		const { req, res, next, handlers } = createMocks({
			route: "/monitors",
		});

		requestLoggerMiddleware(req, res, next);

		handlers.close();
		handlers.finish();

		expect(logger.warn).toHaveBeenCalledOnce();
		expect(logger.info).not.toHaveBeenCalled();
	});

	it("uses unmatched for unknown routes without exposing the URL", () => {
		const { req, res, next, handlers } = createMocks();

		requestLoggerMiddleware(req, res, next);
		handlers.finish();

		expect(logger.info).toHaveBeenCalledWith(
			expect.objectContaining({
				route: "unmatched",
			}),
		);

		const loggedEvent = vi.mocked(logger.info).mock.calls[0][0];

		expect(JSON.stringify(loggedEvent)).not.toContain("secret");
		expect(JSON.stringify(loggedEvent)).not.toContain("token");
	});

	it("records request duration", () => {
		const { req, res, next, handlers } = createMocks({
			route: "/monitors",
		});

		requestLoggerMiddleware(req, res, next);
		handlers.finish();

		expect(logger.info).toHaveBeenCalledWith(
			expect.objectContaining({
				durationMs: expect.any(Number),
			}),
		);

		const loggedEvent = vi.mocked(logger.info).mock.calls[0][0];

		expect(loggedEvent.durationMs).toBeGreaterThanOrEqual(0);
	});
});
