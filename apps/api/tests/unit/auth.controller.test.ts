import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { logoutUserMock } = vi.hoisted(() => ({
	logoutUserMock: vi.fn(),
}));

vi.mock("../../src/config/env", () => ({
	env: {
		NODE_ENV: "test",
		REFRESH_TOKEN_DAYS: 7,
	},
}));

vi.mock("../../src/config/database", () => ({
	prisma: {
		user: {
			findUnique: vi.fn(),
		},
	},
}));

vi.mock("../../src/modules/auth/auth.service", () => ({
	registerUser: vi.fn(),
	loginUser: vi.fn(),
	refreshUserSession: vi.fn(),
	logoutUser: logoutUserMock,
}));

import { logout } from "../../src/modules/auth/auth.controller";

function createResponse() {
	const res = {
		clearCookie: vi.fn(),
		status: vi.fn(),
		json: vi.fn(),
	};

	res.status.mockReturnValue(res);
	res.json.mockReturnValue(res);

	return res;
}

describe("Auth controller - logout", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		logoutUserMock.mockResolvedValue(undefined);
	});

	it("revokes the refresh session and clears the cookie", async () => {
		const req = {
			cookies: {
				pulsewatch_refresh: "test-refresh-token",
			},
		} as unknown as Request;

		const res = createResponse();

		await logout(req, res as unknown as Response);

		expect(logoutUserMock).toHaveBeenCalledWith("test-refresh-token");

		expect(res.clearCookie).toHaveBeenCalledWith("pulsewatch_refresh", {
			httpOnly: true,
			secure: false,
			sameSite: "lax",
			path: "/api/v1/auth",
		});

		expect(res.status).toHaveBeenCalledWith(200);
		expect(res.json).toHaveBeenCalledWith({
			success: true,
			message: "Logged out successfully",
		});
	});

	it("clears the cookie and propagates the error when session revocation fails", async () => {
		const databaseError = new Error("Database unavailable");

		logoutUserMock.mockRejectedValue(databaseError);

		const req = {
			cookies: {
				pulsewatch_refresh: "test-refresh-token",
			},
		} as unknown as Request;

		const res = createResponse();

		await expect(logout(req, res as unknown as Response)).rejects.toBe(
			databaseError,
		);

		expect(res.clearCookie).toHaveBeenCalledWith("pulsewatch_refresh", {
			httpOnly: true,
			secure: false,
			sameSite: "lax",
			path: "/api/v1/auth",
		});

		expect(res.status).not.toHaveBeenCalled();
		expect(res.json).not.toHaveBeenCalled();
	});
});
