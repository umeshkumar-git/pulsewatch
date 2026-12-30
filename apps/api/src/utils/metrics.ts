const MAX_ROUTE_ENTRIES = 100;
const MAX_LATENCY_SAMPLES_PER_ROUTE = 1_000;

export interface HttpRequestMetric {
	method: string;
	route: string;
	statusCode?: number;
	durationMs: number;
	aborted?: boolean;
}

export interface RouteMetricsSnapshot {
	method: string;
	route: string;
	totalRequests: number;
	clientErrors: number;
	serverErrors: number;
	abortedRequests: number;
	p50LatencyMs: number | null;
	p95LatencyMs: number | null;
}

export interface MetricsSnapshot {
	totalRequests: number;
	clientErrors: number;
	serverErrors: number;
	abortedRequests: number;
	routes: readonly RouteMetricsSnapshot[];
}

interface RouteMetrics {
	method: string;
	route: string;
	totalRequests: number;
	clientErrors: number;
	serverErrors: number;
	abortedRequests: number;
	latencySamples: number[];
}

const routes = new Map<string, RouteMetrics>();

const totals = {
	totalRequests: 0,
	clientErrors: 0,
	serverErrors: 0,
	abortedRequests: 0,
};

const OVERFLOW_ROUTE = "other";

function normalizeMethod(method: string): string {
	const normalized = method.trim().toUpperCase();
	return normalized || "UNKNOWN";
}

function normalizeRoute(route: string): string {
	const normalized = route.trim();
	return normalized || "unmatched";
}

function getRouteKey(method: string, route: string): string {
	return `${method} ${route}`;
}

function getOrCreateRouteMetrics(method: string, route: string): RouteMetrics {
	const key = getRouteKey(method, route);
	const existing = routes.get(key);

	if (existing) {
		return existing;
	}

	if (routes.size >= MAX_ROUTE_ENTRIES - 1) {
		const overflowKey = getRouteKey("OTHER", OVERFLOW_ROUTE);
		let overflow = routes.get(overflowKey);

		if (!overflow) {
			// Reserve the final slot for aggregated overflow metrics.
                        overflow = {
				method: "OTHER",
				route: OVERFLOW_ROUTE,
				totalRequests: 0,
				clientErrors: 0,
				serverErrors: 0,
				abortedRequests: 0,
				latencySamples: [],
			};

			routes.set(overflowKey, overflow);
		}

		return overflow;
	}

	const entry: RouteMetrics = {
		method,
		route,
		totalRequests: 0,
		clientErrors: 0,
		serverErrors: 0,
		abortedRequests: 0,
		latencySamples: [],
	};

	routes.set(key, entry);
	return entry;
}

function calculatePercentile(
	samples: readonly number[],
	percentile: number,
): number | null {
	if (samples.length === 0) {
		return null;
	}

	const sorted = [...samples].sort((a, b) => a - b);
	const index = Math.ceil(percentile * sorted.length) - 1;

	return sorted[Math.max(0, index)];
}

function recordLatency(entry: RouteMetrics, durationMs: number): void {
	if (!Number.isFinite(durationMs) || durationMs < 0) {
		return;
	}

	entry.latencySamples.push(durationMs);

	if (entry.latencySamples.length > MAX_LATENCY_SAMPLES_PER_ROUTE) {
		entry.latencySamples.shift();
	}
}

/**
 * Records one completed or aborted HTTP request.
 *
 * Aborted requests are counted separately and do not contribute
 * to completed-request totals or HTTP status counters.
 */
export function recordHttpRequest(metric: HttpRequestMetric): void {
	const method = normalizeMethod(metric.method);
	const route = normalizeRoute(metric.route);

	const entry = getOrCreateRouteMetrics(method, route);

	if (metric.aborted) {
		totals.abortedRequests += 1;
		entry.abortedRequests += 1;
		return;
	}

	if (
		metric.statusCode === undefined ||
		!Number.isInteger(metric.statusCode) ||
		metric.statusCode < 100 ||
		metric.statusCode > 599
	) {
		throw new Error(
			"A valid HTTP statusCode is required for completed requests",
		);
	}

	totals.totalRequests += 1;
	entry.totalRequests += 1;

	if (metric.statusCode >= 400 && metric.statusCode < 500) {
		totals.clientErrors += 1;
		entry.clientErrors += 1;
	} else if (metric.statusCode >= 500) {
		totals.serverErrors += 1;
		entry.serverErrors += 1;
	}

	recordLatency(entry, metric.durationMs);
}

/**
 * Returns a detached snapshot of the current metrics.
 * Mutating the returned object cannot change internal metrics.
 */
export function getMetricsSnapshot(): MetricsSnapshot {
	const routeSnapshots: RouteMetricsSnapshot[] = [];

	for (const entry of routes.values()) {
		routeSnapshots.push({
			method: entry.method,
			route: entry.route,
			totalRequests: entry.totalRequests,
			clientErrors: entry.clientErrors,
			serverErrors: entry.serverErrors,
			abortedRequests: entry.abortedRequests,
			p50LatencyMs: calculatePercentile(entry.latencySamples, 0.5),
			p95LatencyMs: calculatePercentile(entry.latencySamples, 0.95),
		});
	}

	return {
		totalRequests: totals.totalRequests,
		clientErrors: totals.clientErrors,
		serverErrors: totals.serverErrors,
		abortedRequests: totals.abortedRequests,
		routes: routeSnapshots,
	};
}

/**
 * Resets all metrics.
 * Intended primarily for deterministic tests.
 */
export function resetMetrics(): void {
	totals.totalRequests = 0;
	totals.clientErrors = 0;
	totals.serverErrors = 0;
	totals.abortedRequests = 0;

	routes.clear();
}
