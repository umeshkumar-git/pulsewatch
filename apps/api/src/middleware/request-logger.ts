import type { Request, Response, NextFunction } from "express";
import { performance } from "node:perf_hooks";
import { logger } from "../utils/logger";
import { recordHttpRequest } from "../utils/metrics";

function getRoutePattern(req: Request): string {
	// Prefer Express route pattern if available
	if (req.route && req.route.path) {
		return req.baseUrl ? req.baseUrl + req.route.path : req.route.path;
	}
	// Fallback: use originalUrl without query string
	return "unmatched";
}

export function requestLoggerMiddleware(
	req: Request,
	res: Response,
	next: NextFunction,
) {
	const start = performance.now();
	let completed = false;

	function logRequest(outcome: "info" | "warn" | "error", aborted = false) {
		if (completed) return;
		completed = true;
		const durationMs = Math.round(performance.now() - start);
		const route = getRoutePattern(req);

		recordHttpRequest({
			method: req.method,
			route,
			durationMs,
			...(aborted ? { aborted: true } : { statusCode: res.statusCode }),
		});
		logger[outcome]({
			component: "http",
			event: aborted ? "request.aborted" : "request.completed",
			message: aborted
				? `${req.method} ${route} request aborted`
				: `${req.method} ${route} ${res.statusCode}`,
			requestId: req.requestId,
			method: req.method,
			route,
			...(!aborted ? { statusCode: res.statusCode } : {}),
			durationMs,
			...(aborted ? { outcome: "client_aborted" } : {}),
		});
	}
	res.on("finish", () => {
		if (res.statusCode >= 500) logRequest("error");
		else if (res.statusCode >= 400) logRequest("warn");
		else logRequest("info");
	});

	res.on("close", () => {
		if (!res.writableFinished) logRequest("warn", true);
	});

	next();
}
