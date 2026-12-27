import crypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, txMock, argon2Mock, jwtMock } = vi.hoisted(() => {
	const tx = {
		refreshSession: {
			findUnique: vi.fn(),
			updateMany: vi.fn(),
			create: vi.fn(),
		},
	};

	return {
		txMock: tx,
		prismaMock: {
			user: {
				findUnique: vi.fn(),
				create: vi.fn(),
			},
			refreshSession: {
				create: vi.fn(),
				updateMany: vi.fn(),
			},
			$transaction: vi.fn(),
		},
		argon2Mock: {
			hash: vi.fn(),
			verify: vi.fn(),
			argon2id: 2,
		},
		jwtMock: {
			sign: vi.fn(() => "signed-access-token"),
		},
	};
});

vi.mock("../../src/config/env", () => ({
	env: {
		ACCESS_TOKEN_SECRET: "test-access-token-secret-minimum-32-chars",
		ACCESS_TOKEN_EXPIRES_IN: "15m",
		REFRESH_TOKEN_DAYS: 7,
	},
}));

vi.mock("../../src/config/database", () => ({
	prisma: prismaMock,
}));

vi.mock("argon2", () => ({
	default: argon2Mock,
	...argon2Mock,
}));

vi.mock("jsonwebtoken", () => ({
	default: jwtMock,
	...jwtMock,
}));

import {
	loginUser,
	logoutUser,
	refreshUserSession,
	registerUser,
} from "../../src/modules/auth/auth.service";

describe("Auth service", () => {
	beforeEach(() => {
		vi.clearAllMocks();

		prismaMock.$transaction.mockImplementation(
			async (cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock),
		);
		argon2Mock.hash.mockResolvedValue("hashed-password");
		argon2Mock.verify.mockResolvedValue(true);
		prismaMock.refreshSession.create.mockResolvedValue({});
		prismaMock.refreshSession.updateMany.mockResolvedValue({ count: 1 });
		txMock.refreshSession.updateMany.mockResolvedValue({ count: 1 });
		txMock.refreshSession.create.mockResolvedValue({});
	});

	describe("registerUser", () => {
		it("registers a new user, normalizes email, and creates a session", async () => {
			prismaMock.user.findUnique.mockResolvedValue(null);
			prismaMock.user.create.mockResolvedValue({
				id: "user-1",
				name: "Alice",
				email: "alice@example.com",
			});

			const result = await registerUser({
				name: "Alice",
				email: "Alice@Example.com",
				password: "StrongPassword123!",
			});

			expect(prismaMock.user.findUnique).toHaveBeenCalledWith({
				where: { email: "alice@example.com" },
			});
			expect(argon2Mock.hash).toHaveBeenCalledWith("StrongPassword123!", {
				type: argon2Mock.argon2id,
			});
			expect(result.user.email).toBe("alice@example.com");
			expect(result.accessToken).toBe("signed-access-token");
			expect(typeof result.refreshToken).toBe("string");
			expect(prismaMock.refreshSession.create).toHaveBeenCalledTimes(1);
		});

		it("rejects registration when email already exists", async () => {
			prismaMock.user.findUnique.mockResolvedValue({ id: "existing-id" });

			await expect(
				registerUser({
					name: "Alice",
					email: "alice@example.com",
					password: "StrongPassword123!",
				}),
			).rejects.toThrow("EMAIL_ALREADY_EXISTS");

			expect(prismaMock.user.create).not.toHaveBeenCalled();
		});
	});

	describe("loginUser", () => {
		it("rejects an unknown email with INVALID_CREDENTIALS", async () => {
			prismaMock.user.findUnique.mockResolvedValue(null);

			await expect(
				loginUser({
					email: "unknown@example.com",
					password: "StrongPassword123!",
				}),
			).rejects.toThrow("INVALID_CREDENTIALS");

			expect(argon2Mock.verify).not.toHaveBeenCalled();
		});

		it("rejects an incorrect password with INVALID_CREDENTIALS", async () => {
			prismaMock.user.findUnique.mockResolvedValue({
				id: "user-1",
				name: "Alice",
				email: "alice@example.com",
				passwordHash: "stored-hash",
			});
			argon2Mock.verify.mockResolvedValue(false);

			await expect(
				loginUser({
					email: "alice@example.com",
					password: "WrongPassword123!",
				}),
			).rejects.toThrow("INVALID_CREDENTIALS");

			expect(prismaMock.refreshSession.create).not.toHaveBeenCalled();
		});

		it("returns user and tokens on valid credentials", async () => {
			prismaMock.user.findUnique.mockResolvedValue({
				id: "user-1",
				name: "Alice",
				email: "alice@example.com",
				passwordHash: "stored-hash",
			});

			const result = await loginUser({
				email: "ALICE@example.com",
				password: "StrongPassword123!",
			});

			expect(result.user).toEqual({
				id: "user-1",
				name: "Alice",
				email: "alice@example.com",
			});
			expect(result.accessToken).toBe("signed-access-token");
			expect(typeof result.refreshToken).toBe("string");
		});
	});

	describe("refreshUserSession", () => {
		const rawToken = "valid-refresh-token";
		const tokenHash = crypto
			.createHash("sha256")
			.update(rawToken)
			.digest("hex");

		it("rejects an unknown refresh token", async () => {
			txMock.refreshSession.findUnique.mockResolvedValue(null);

			await expect(refreshUserSession(rawToken)).rejects.toThrow(
				"INVALID_REFRESH_TOKEN",
			);
		});

		it("rejects an expired refresh token and revokes it", async () => {
			txMock.refreshSession.findUnique.mockResolvedValue({
				id: "session-1",
				userId: "user-1",
				familyId: "family-1",
				tokenHash,
				revokedAt: null,
				expiresAt: new Date(Date.now() - 60_000),
			});

			await expect(refreshUserSession(rawToken)).rejects.toThrow(
				"INVALID_REFRESH_TOKEN",
			);

			expect(txMock.refreshSession.updateMany).toHaveBeenCalledWith(
				expect.objectContaining({
					where: { id: "session-1", revokedAt: null },
				}),
			);
			expect(txMock.refreshSession.create).not.toHaveBeenCalled();
		});

		it("revokes the entire token family when a rotated token is replayed", async () => {
			txMock.refreshSession.findUnique.mockResolvedValue({
				id: "session-1",
				userId: "user-1",
				familyId: "family-1",
				tokenHash,
				revokedAt: new Date(Date.now() - 10_000),
				expiresAt: new Date(Date.now() + 60_000),
			});

			await expect(refreshUserSession(rawToken)).rejects.toThrow(
				"INVALID_REFRESH_TOKEN",
			);

			expect(txMock.refreshSession.updateMany).toHaveBeenCalledWith(
				expect.objectContaining({
					where: { familyId: "family-1", revokedAt: null },
				}),
			);
			expect(txMock.refreshSession.create).not.toHaveBeenCalled();
		});

		it("rejects concurrent refresh when conditional revoke count is 0", async () => {
			txMock.refreshSession.findUnique.mockResolvedValue({
				id: "session-1",
				userId: "user-1",
				familyId: "family-1",
				tokenHash,
				revokedAt: null,
				expiresAt: new Date(Date.now() + 60_000),
			});
			txMock.refreshSession.updateMany
				.mockResolvedValueOnce({ count: 0 })
				.mockResolvedValueOnce({ count: 1 });

			await expect(refreshUserSession(rawToken)).rejects.toThrow(
				"INVALID_REFRESH_TOKEN",
			);

			expect(txMock.refreshSession.create).not.toHaveBeenCalled();
		});

		it("rotates a valid refresh token and returns new tokens", async () => {
			txMock.refreshSession.findUnique.mockResolvedValue({
				id: "session-1",
				userId: "user-1",
				familyId: "family-1",
				tokenHash,
				revokedAt: null,
				expiresAt: new Date(Date.now() + 60_000),
			});

			const result = await refreshUserSession(rawToken);

			expect(result.accessToken).toBe("signed-access-token");
			expect(result.refreshToken).not.toBe(rawToken);
			expect(txMock.refreshSession.create).toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({
						userId: "user-1",
						familyId: "family-1",
					}),
				}),
			);
		});
	});

	describe("logoutUser", () => {
		it("does nothing when refresh token is absent", async () => {
			await logoutUser(undefined);
			expect(prismaMock.refreshSession.updateMany).not.toHaveBeenCalled();
		});

		it("revokes the matching active refresh session using its token hash", async () => {
			const rawToken = "active-refresh-token";
			const expectedHash = crypto
				.createHash("sha256")
				.update(rawToken)
				.digest("hex");

			await logoutUser(rawToken);

			expect(prismaMock.refreshSession.updateMany).toHaveBeenCalledWith({
				where: {
					tokenHash: expectedHash,
					revokedAt: null,
				},
				data: {
					revokedAt: expect.any(Date),
				},
			});
		});
	});
});
