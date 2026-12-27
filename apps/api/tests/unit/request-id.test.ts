import { describe, it, expect, vi } from "vitest";
import type { Request, Response, NextFunction } from "express";
import { requestIdMiddleware } from "../../src/middleware/request-id";

describe("request ID middleware", () => {
	function createMocks(requestId?: string) {
		const req = {
			header: vi.fn().mockReturnValue(requestId),
		} as unknown as Request;

		const res = {
			setHeader: vi.fn(),
		} as unknown as Response;

		const next = vi.fn() as NextFunction;

		return { req, res, next };
	}

	it("generates a 40-character hexadecimal request ID", () => {
		const { req, res, next } = createMocks();

		requestIdMiddleware(req, res, next);

		expect(req.requestId).toMatch(/^[a-f0-9]{40}$/);
		expect(res.setHeader).toHaveBeenCalledWith(
			"x-request-id",
			req.requestId,
		);
		expect(next).toHaveBeenCalledOnce();
	});

	it("preserves a valid incoming request ID", () => {
		const incomingId = "a".repeat(32);
		const { req, res, next } = createMocks(incomingId);

		requestIdMiddleware(req, res, next);

		expect(req.requestId).toBe(incomingId);
		expect(res.setHeader).toHaveBeenCalledWith("x-request-id", incomingId);
		expect(next).toHaveBeenCalledOnce();
	});

	it.each(["invalid-id", "short", "a".repeat(65), "abc123!@#"])(
		"replaces invalid incoming ID: %s",
		(incomingId) => {
			const { req, res, next } = createMocks(incomingId);

			requestIdMiddleware(req, res, next);

			expect(req.requestId).toMatch(/^[a-f0-9]{40}$/);
			expect(req.requestId).not.toBe(incomingId);
			expect(res.setHeader).toHaveBeenCalledWith(
				"x-request-id",
				req.requestId,
			);
			expect(next).toHaveBeenCalledOnce();
		},
	);
});
