import type { NextFunction, Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { METRICS_TOKEN } = vi.hoisted(() => ({
        METRICS_TOKEN: "test-metrics-token-secret-minimum-32-chars",
}));

vi.mock("../../src/config/env", () => ({
        env: {
                METRICS_ACCESS_TOKEN: METRICS_TOKEN,
        },
}));

import { requireMetricsAuth } from "../../src/middleware/require-metrics-auth";

function createMockResponse() {
        const res = {
                status: vi.fn(),
                json: vi.fn(),
        } as unknown as Response;

        (res.status as ReturnType<typeof vi.fn>).mockReturnValue(res);
        (res.json as ReturnType<typeof vi.fn>).mockReturnValue(res);

        return res;
}

describe("requireMetricsAuth middleware", () => {
        let next: NextFunction;

        beforeEach(() => {
                vi.clearAllMocks();
                next = vi.fn() as unknown as NextFunction;
        });

        it("rejects missing Authorization header with 401", () => {
                const req = { headers: {} } as Request;
                const res = createMockResponse();

                requireMetricsAuth(req, res, next);

                expect(res.status).toHaveBeenCalledWith(401);
                expect(res.json).toHaveBeenCalledWith({
                        success: false,
                        message: "Authentication required",
                });
                expect(next).not.toHaveBeenCalled();
        });

        it.each([
                "Basic abc123",
                "Bearer",
                "token-without-scheme",
                "",
        ])("rejects malformed Authorization header %s", (header) => {
                const req = {
                        headers: { authorization: header },
                } as Request;
                const res = createMockResponse();

                requireMetricsAuth(req, res, next);

                expect(res.status).toHaveBeenCalledWith(401);
                expect(next).not.toHaveBeenCalled();
        });

        it("rejects an empty Bearer token", () => {
                const req = {
                        headers: { authorization: "Bearer " },
                } as Request;
                const res = createMockResponse();

                requireMetricsAuth(req, res, next);

                expect(res.status).toHaveBeenCalledWith(401);
                expect(next).not.toHaveBeenCalled();
        });

        it("rejects an invalid token with the same length", () => {
                const invalidToken = "x".repeat(METRICS_TOKEN.length);
                const req = {
                        headers: { authorization: `Bearer ${invalidToken}` },
                } as Request;
                const res = createMockResponse();

                requireMetricsAuth(req, res, next);

                expect(res.status).toHaveBeenCalledWith(401);
                expect(res.json).toHaveBeenCalledWith({
                        success: false,
                        message: "Invalid metrics token",
                });
                expect(next).not.toHaveBeenCalled();
        });

        it("rejects a token with a different length", () => {
                const req = {
                        headers: { authorization: "Bearer short-token" },
                } as Request;
                const res = createMockResponse();

                requireMetricsAuth(req, res, next);

                expect(res.status).toHaveBeenCalledWith(401);
                expect(next).not.toHaveBeenCalled();
        });

        it("calls next() for a valid metrics token", () => {
                const req = {
                        headers: {
                                authorization: `Bearer ${METRICS_TOKEN}`,
                        },
                } as Request;
                const res = createMockResponse();

                requireMetricsAuth(req, res, next);

                expect(next).toHaveBeenCalledTimes(1);
                expect(res.status).not.toHaveBeenCalled();
                expect(res.json).not.toHaveBeenCalled();
        });
});
