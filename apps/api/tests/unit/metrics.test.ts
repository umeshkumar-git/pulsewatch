import { afterEach, describe, expect, it } from "vitest";

import {
	getMetricsSnapshot,
	recordHttpRequest,
	resetMetrics,
} from "../../src/utils/metrics";

describe("HTTP metrics collector", () => {
	afterEach(() => {
		resetMetrics();
	});

	describe("recordHttpRequest()", () => {
		it("records successful HTTP requests", () => {
			recordHttpRequest({
				method: "GET",
				route: "/api/v1/monitors",
				statusCode: 200,
				durationMs: 25,
			});

			const snapshot = getMetricsSnapshot();

			expect(snapshot.totalRequests).toBe(1);
			expect(snapshot.clientErrors).toBe(0);
			expect(snapshot.serverErrors).toBe(0);
			expect(snapshot.abortedRequests).toBe(0);

			expect(snapshot.routes).toHaveLength(1);
			expect(snapshot.routes[0]).toMatchObject({
				method: "GET",
				route: "/api/v1/monitors",
				totalRequests: 1,
				clientErrors: 0,
				serverErrors: 0,
				abortedRequests: 0,
				p50LatencyMs: 25,
				p95LatencyMs: 25,
			});
		});

		it("counts 4xx client errors separately", () => {
			recordHttpRequest({
				method: "GET",
				route: "/api/v1/monitors",
				statusCode: 404,
				durationMs: 15,
			});

			recordHttpRequest({
				method: "POST",
				route: "/api/v1/monitors",
				statusCode: 400,
				durationMs: 20,
			});

			const snapshot = getMetricsSnapshot();

			expect(snapshot.totalRequests).toBe(2);
			expect(snapshot.clientErrors).toBe(2);
			expect(snapshot.serverErrors).toBe(0);
		});

		it("counts 5xx server errors separately", () => {
			recordHttpRequest({
				method: "GET",
				route: "/api/v1/monitors",
				statusCode: 500,
				durationMs: 50,
			});

			recordHttpRequest({
				method: "GET",
				route: "/api/v1/health",
				statusCode: 503,
				durationMs: 75,
			});

			const snapshot = getMetricsSnapshot();

			expect(snapshot.totalRequests).toBe(2);
			expect(snapshot.clientErrors).toBe(0);
			expect(snapshot.serverErrors).toBe(2);
		});

		it("counts aborted requests separately from completed requests", () => {
			recordHttpRequest({
				method: "GET",
				route: "/api/v1/monitors",
				durationMs: 30,
				aborted: true,
			});

			const snapshot = getMetricsSnapshot();

			expect(snapshot.totalRequests).toBe(0);
			expect(snapshot.clientErrors).toBe(0);
			expect(snapshot.serverErrors).toBe(0);
			expect(snapshot.abortedRequests).toBe(1);

			expect(snapshot.routes[0]).toMatchObject({
				totalRequests: 0,
				abortedRequests: 1,
				p50LatencyMs: null,
				p95LatencyMs: null,
			});
		});

		it("normalizes HTTP methods to uppercase", () => {
			recordHttpRequest({
				method: "get",
				route: "/api/v1/health",
				statusCode: 200,
				durationMs: 10,
			});

			expect(getMetricsSnapshot().routes[0].method).toBe("GET");
		});

		it("uses unmatched for an empty route", () => {
			recordHttpRequest({
				method: "GET",
				route: "",
				statusCode: 200,
				durationMs: 10,
			});

			expect(getMetricsSnapshot().routes[0].route).toBe("unmatched");
		});

		it("rejects completed requests with an invalid status code", () => {
			expect(() =>
				recordHttpRequest({
					method: "GET",
					route: "/api/v1/health",
					statusCode: 600,
					durationMs: 10,
				}),
			).toThrow(
				"A valid HTTP statusCode is required for completed requests",
			);

			expect(getMetricsSnapshot().totalRequests).toBe(0);
		});

		it("does not record invalid latency samples", () => {
			recordHttpRequest({
				method: "GET",
				route: "/api/v1/health",
				statusCode: 200,
				durationMs: -10,
			});

			recordHttpRequest({
				method: "GET",
				route: "/api/v1/health",
				statusCode: 200,
				durationMs: Number.NaN,
			});

			const snapshot = getMetricsSnapshot();

			expect(snapshot.totalRequests).toBe(2);
			expect(snapshot.routes[0].p50LatencyMs).toBeNull();
			expect(snapshot.routes[0].p95LatencyMs).toBeNull();
		});

		it("tracks metrics independently for each route and method", () => {
			recordHttpRequest({
				method: "GET",
				route: "/api/v1/monitors",
				statusCode: 200,
				durationMs: 10,
			});

			recordHttpRequest({
				method: "POST",
				route: "/api/v1/monitors",
				statusCode: 201,
				durationMs: 20,
			});

			recordHttpRequest({
				method: "GET",
				route: "/api/v1/health",
				statusCode: 200,
				durationMs: 5,
			});

			const snapshot = getMetricsSnapshot();

			expect(snapshot.routes).toHaveLength(3);
			expect(snapshot.totalRequests).toBe(3);
		});
	});

	describe("latency percentiles", () => {
		it("calculates p50 and p95 using nearest-rank percentile", () => {
			const durations = Array.from(
				{ length: 100 },
				(_, index) => index + 1,
			);

			for (const durationMs of durations) {
				recordHttpRequest({
					method: "GET",
					route: "/api/v1/health",
					statusCode: 200,
					durationMs,
				});
			}

			const route = getMetricsSnapshot().routes[0];

			expect(route.p50LatencyMs).toBe(50);
			expect(route.p95LatencyMs).toBe(95);
		});

		it("keeps only the latest 1000 latency samples per route", () => {
			for (let index = 1; index <= 1_001; index += 1) {
				recordHttpRequest({
					method: "GET",
					route: "/api/v1/health",
					statusCode: 200,
					durationMs: index,
				});
			}

			const route = getMetricsSnapshot().routes[0];

			// The first sample (1 ms) has been discarded.
			// Retained samples are 2 through 1001.
			expect(route.totalRequests).toBe(1_001);
			expect(route.p50LatencyMs).toBe(501);
			expect(route.p95LatencyMs).toBe(951);
		});
	});

	describe("route cardinality", () => {
		it("limits route entries to 100 without evicting existing route metrics", () => {
			// Fill the 99 individual route slots.
			for (let index = 0; index < 99; index += 1) {
				recordHttpRequest({
					method: "GET",
					route: `/api/v1/monitors/${index}`,
					statusCode: 200,
					durationMs: 10,
				});
			}

			// Record another request against an existing route.
			recordHttpRequest({
				method: "GET",
				route: "/api/v1/monitors/0",
				statusCode: 500,
				durationMs: 20,
			});

			// New routes should be aggregated into the overflow entry.
			for (let index = 99; index < 150; index += 1) {
				recordHttpRequest({
					method: "GET",
					route: `/api/v1/monitors/${index}`,
					statusCode: 200,
					durationMs: 10,
				});
			}

			const snapshot = getMetricsSnapshot();

			expect(snapshot.routes).toHaveLength(100);
			expect(snapshot.totalRequests).toBe(151);

			const originalRoute = snapshot.routes.find(
				(route) => route.route === "/api/v1/monitors/0",
			);

			expect(originalRoute).toMatchObject({
				totalRequests: 2,
				serverErrors: 1,
			});

			const overflow = snapshot.routes.find(
				(route) => route.method === "OTHER" && route.route === "other",
			);

			expect(overflow).toMatchObject({
				totalRequests: 51,
			});
		});

		it("aggregates overflow routes under the other entry", () => {
			for (let index = 0; index < 150; index += 1) {
				recordHttpRequest({
					method: "GET",
					route: `/api/v1/monitors/${index}`,
					statusCode: 200,
					durationMs: 10,
				});
			}

			const snapshot = getMetricsSnapshot();

			const overflow = snapshot.routes.find(
				(route) => route.method === "OTHER" && route.route === "other",
			);

			expect(overflow).toBeDefined();
			expect(overflow?.totalRequests).toBeGreaterThan(0);
		});
	});

	describe("getMetricsSnapshot()", () => {
		it("returns detached snapshots that cannot mutate internal metrics", () => {
			recordHttpRequest({
				method: "GET",
				route: "/api/v1/health",
				statusCode: 200,
				durationMs: 10,
			});

			const snapshot = getMetricsSnapshot();

			// Deliberately mutate the returned object to verify isolation.
			const mutableSnapshot = snapshot as {
				totalRequests: number;
				routes: Array<{ totalRequests: number }>;
			};

			mutableSnapshot.totalRequests = 999;
			mutableSnapshot.routes[0].totalRequests = 999;

			const freshSnapshot = getMetricsSnapshot();

			expect(freshSnapshot.totalRequests).toBe(1);
			expect(freshSnapshot.routes[0].totalRequests).toBe(1);
		});
	});

	describe("resetMetrics()", () => {
		it("resets all counters and route metrics", () => {
			recordHttpRequest({
				method: "GET",
				route: "/api/v1/health",
				statusCode: 200,
				durationMs: 10,
			});

			recordHttpRequest({
				method: "POST",
				route: "/api/v1/monitors",
				statusCode: 500,
				durationMs: 30,
			});

			recordHttpRequest({
				method: "GET",
				route: "/api/v1/monitors",
				durationMs: 20,
				aborted: true,
			});

			resetMetrics();

			expect(getMetricsSnapshot()).toEqual({
				totalRequests: 0,
				clientErrors: 0,
				serverErrors: 0,
				abortedRequests: 0,
				routes: [],
			});
		});
	});
});
