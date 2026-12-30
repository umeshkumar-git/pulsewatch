import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";

import app from "../../src/app";
import { env } from "../../src/config/env";
import { prisma } from "../../src/config/database";
import { resetMetrics } from "../../src/utils/metrics";

describe("GET /api/v1/internal/metrics", () => {
        beforeEach(() => {
                resetMetrics();
        });

        it("rejects requests without an Authorization header", async () => {
                const response = await request(app)
                        .get("/api/v1/internal/metrics")
                        .expect(401);

                expect(response.body).toEqual({
                        success: false,
                        message: "Authentication required",
                });
        });

        it("rejects requests with an invalid metrics token", async () => {
                const response = await request(app)
                        .get("/api/v1/internal/metrics")
                        .set("Authorization", "Bearer invalid-metrics-token")
                        .expect(401);

                expect(response.body.success).toBe(false);
                expect(response.body.message).toBe("Invalid metrics token");
        });

        it("returns aggregate metrics with a valid metrics token", async () => {
                const response = await request(app)
                        .get("/api/v1/internal/metrics")
                        .set("Authorization", `Bearer ${env.METRICS_ACCESS_TOKEN}`)
                        .expect("Content-Type", /json/)
                        .expect(200);

                expect(response.body.success).toBe(true);
                expect(response.body.data).toEqual(
                        expect.objectContaining({
                                totalRequests: expect.any(Number),
                                clientErrors: expect.any(Number),
                                serverErrors: expect.any(Number),
                                abortedRequests: expect.any(Number),
                                routes: expect.any(Array),
                        }),
                );

                expect(JSON.stringify(response.body)).not.toContain(
                        env.METRICS_ACCESS_TOKEN,
                );
        });
});

afterAll(async () => {
        await prisma.$disconnect();
});
