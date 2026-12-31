import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { loginUserMock, refreshUserSessionMock, logoutUserMock } = vi.hoisted(
  () => ({
    loginUserMock: vi.fn(),
    refreshUserSessionMock: vi.fn(),
    logoutUserMock: vi.fn(),
  }),
);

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
  loginUser: loginUserMock,
  refreshUserSession: refreshUserSessionMock,
  logoutUser: logoutUserMock,
}));

import {
  getRefreshCookieOptions,
  login,
  logout,
  refresh,
} from "../../src/modules/auth/auth.controller";

function createResponse() {
  const res = {
    cookie: vi.fn(),
    clearCookie: vi.fn(),
    status: vi.fn(),
    json: vi.fn(),
  };

  res.cookie.mockReturnValue(res);
  res.clearCookie.mockReturnValue(res);
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);

  return res;
}

const testCookieOptions = {
  httpOnly: true,
  secure: false,
  sameSite: "lax",
  path: "/api/v1/auth",
};

const productionCookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: "none",
  path: "/api/v1/auth",
};

describe("Refresh cookie options", () => {
  it("uses cross-site-compatible attributes in production", () => {
    expect(getRefreshCookieOptions("production")).toEqual(
      productionCookieOptions,
    );
  });

  it("keeps lax cookies in non-production environments", () => {
    expect(getRefreshCookieOptions("test")).toEqual(testCookieOptions);
    expect(getRefreshCookieOptions("development")).toEqual(testCookieOptions);
  });
});

describe("Auth controller - login", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    loginUserMock.mockResolvedValue({
      user: { id: "user-1", email: "user@example.com" },
      accessToken: "test-access-token",
      refreshToken: "test-refresh-token",
    });
  });

  it("sets the refresh cookie and returns the access token", async () => {
    const req = {
      body: { email: "user@example.com", password: "password123" },
    } as unknown as Request;
    const res = createResponse();

    await login(req, res as unknown as Response);

    expect(res.cookie).toHaveBeenCalledWith(
      "pulsewatch_refresh",
      "test-refresh-token",
      {
        ...testCookieOptions,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      },
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: {
        user: { id: "user-1", email: "user@example.com" },
        accessToken: "test-access-token",
      },
    });
  });
});

describe("Auth controller - refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    refreshUserSessionMock.mockResolvedValue({
      accessToken: "rotated-access-token",
      refreshToken: "rotated-refresh-token",
    });
  });

  it("rotates the refresh cookie when a valid cookie is provided", async () => {
    const req = {
      cookies: { pulsewatch_refresh: "existing-refresh-token" },
    } as unknown as Request;
    const res = createResponse();

    await refresh(req, res as unknown as Response);

    expect(refreshUserSessionMock).toHaveBeenCalledWith(
      "existing-refresh-token",
    );
    expect(res.cookie).toHaveBeenCalledWith(
      "pulsewatch_refresh",
      "rotated-refresh-token",
      {
        ...testCookieOptions,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      },
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { accessToken: "rotated-access-token" },
    });
  });

  it("rejects a request when the refresh cookie is missing", async () => {
    const req = { cookies: {} } as unknown as Request;
    const res = createResponse();

    await refresh(req, res as unknown as Response);

    expect(refreshUserSessionMock).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: "Refresh token missing",
    });
  });
});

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
    expect(res.clearCookie).toHaveBeenCalledWith(
      "pulsewatch_refresh",
      testCookieOptions,
    );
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

    expect(res.clearCookie).toHaveBeenCalledWith(
      "pulsewatch_refresh",
      testCookieOptions,
    );
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });
});
