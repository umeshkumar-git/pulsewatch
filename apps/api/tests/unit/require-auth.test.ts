import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { SECRET } = vi.hoisted(() => ({
	SECRET: "test-access-token-secret-minimum-32-chars",
}));

vi.mock("../../src/config/env", () => ({
	env: {
		ACCESS_TOKEN_SECRET: SECRET,
	},
}));

import { requireAuth } from "../../src/middleware/require-auth";

function createMockResponse() {
	const res = {
		status: vi.fn(),
		json: vi.fn(),
	} as unknown as Response;

	(res.status as ReturnType<typeof vi.fn>).mockReturnValue(res);
	(res.json as ReturnType<typeof vi.fn>).mockReturnValue(res);
	return res;
}

describe("requireAuth middleware", () => {
	let next: NextFunction;

	beforeEach(() => {
		vi.clearAllMocks();
		next = vi.fn() as unknown as NextFunction;
	});

	it("rejects missing Authorization header with 401", () => {
		const req = { headers: {} } as Request;
		const res = createMockResponse();

		requireAuth(req, res, next);

		expect(res.status).toHaveBeenCalledWith(401);
		expect(res.json).toHaveBeenCalledWith({
			success: false,
			message: "Authentication required",
		});
		expect(next).not.toHaveBeenCalled();
	});

	it.each(["Basic abc123", "Bearer", "token-without-scheme"])(
		"rejects malformed Authorization header %s with 401",
		(header) => {
			const req = { headers: { authorization: header } } as Request;
			const res = createMockResponse();

			requireAuth(req, res, next);

			expect(res.status).toHaveBeenCalledWith(401);
			expect(next).not.toHaveBeenCalled();
		},
	);

	it("rejects invalid JWT with 401", () => {
		const req = {
			headers: { authorization: "Bearer not-a-valid-jwt" },
		} as Request;
		const res = createMockResponse();

		requireAuth(req, res, next);

		expect(res.status).toHaveBeenCalledWith(401);
		expect(res.json).toHaveBeenCalledWith({
			success: false,
			message: "Invalid or expired access token",
		});
		expect(next).not.toHaveBeenCalled();
	});

	it("rejects expired JWT with 401", () => {
		const expiredToken = jwt.sign({ sub: "user-1" }, SECRET, {
			expiresIn: -10,
		});
		const req = {
			headers: { authorization: `Bearer ${expiredToken}` },
		} as Request;
		const res = createMockResponse();

		requireAuth(req, res, next);

		expect(res.status).toHaveBeenCalledWith(401);
		expect(res.json).toHaveBeenCalledWith({
			success: false,
			message: "Invalid or expired access token",
		});
		expect(next).not.toHaveBeenCalled();
	});

	it("rejects JWT without string sub claim with 401", () => {
		const tokenWithoutSub = jwt.sign({ role: "admin" }, SECRET, {
			expiresIn: "15m",
		});
		const req = {
			headers: { authorization: `Bearer ${tokenWithoutSub}` },
		} as Request;
		const res = createMockResponse();

		requireAuth(req, res, next);

		expect(res.status).toHaveBeenCalledWith(401);
		expect(res.json).toHaveBeenCalledWith({
			success: false,
			message: "Invalid access token",
		});
		expect(next).not.toHaveBeenCalled();
	});

	it("populates req.user and calls next() for a valid JWT", () => {
		const validToken = jwt.sign({ sub: "user-123" }, SECRET, {
			expiresIn: "15m",
		});
		const req = {
			headers: { authorization: `Bearer ${validToken}` },
		} as Request;
		const res = createMockResponse();

		requireAuth(req, res, next);

		expect(req.user).toEqual({ id: "user-123" });
		expect(next).toHaveBeenCalledTimes(1);
		expect(res.status).not.toHaveBeenCalled();
	});
});
