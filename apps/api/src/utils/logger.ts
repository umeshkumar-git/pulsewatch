const SERVICE_NAME = "pulsewatch-api";
const MAX_ERROR_MESSAGE_LENGTH = 200;

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEvent {
	timestamp: string;
	level: LogLevel;
	service: string;
	component: string;
	event: string;
	message: string;
	requestId?: string;
	method?: string;
	route?: string;
	statusCode?: number;
	durationMs?: number;
	monitorId?: string;
	generation?: string;
	latencyMs?: number;
	notificationId?: string;
	incidentId?: string;
	eventType?: string;
	staleCount?: number;
	enqueuedCount?: number;
	failedCount?: number;
	dueCount?: number;
	signal?: string;
	attempted?: number;
	stage?: string;
	redisStatus?: string;
	redisReady?: boolean;
	reconnectDelayMs?: number;
	jobId?: string;
	attemptCount?: number;
	deliveryOutcome?: "RETRY" | "FAILED" | "UNKNOWN";
	outcome?: "client_aborted";
	errorName?: string;
	errorCode?: string | number;
	errorMessage?: string;
}

type LogInput = {
	component: string;
	event: string;
	message: string;
	requestId?: string;
	method?: string;
	route?: string;
	statusCode?: number;
	durationMs?: number;
	monitorId?: string;
	generation?: string;
	latencyMs?: number;
	notificationId?: string;
	incidentId?: string;
	eventType?: string;
	staleCount?: number;
	enqueuedCount?: number;
	failedCount?: number;
	dueCount?: number;
	signal?: string;
	attempted?: number;
	stage?: string;
	redisStatus?: string;
	redisReady?: boolean;
	reconnectDelayMs?: number;
	jobId?: string;
	attemptCount?: number;
	deliveryOutcome?: "RETRY" | "FAILED" | "UNKNOWN";
	outcome?: "client_aborted";
	error?: unknown;
};

const SECRET_PATTERN =
	/(bearer\s+)[^\s,;]+|(password|passwd|pwd|token|access_token|refresh_token|api[_-]?key|key|secret|authorization|auth|client_secret)=([^&\s,;]+)/gi;

function redactSensitive(value: string): string {
	let result = value.replace(
		/([a-z][a-z0-9+.-]*:\/\/)([^:/@\s]+):([^@\s/]+)@/gi,
		"$1$2:[REDACTED]@",
	);

	result = result.replace(
		SECRET_PATTERN,
		(_match, bearerPrefix: string | undefined, key: string | undefined) =>
			bearerPrefix ? `${bearerPrefix}[REDACTED]` : `${key}=[REDACTED]`,
	);

	return result;
}

function safeStringify(obj: unknown): string {
	try {
		return JSON.stringify(obj);
	} catch {
		return JSON.stringify({
			timestamp: new Date().toISOString(),
			level: "error",
			service: SERVICE_NAME,
			component: "logger",
			event: "serialization.failed",
			message: "Log event could not be serialized",
		});
	}
}

export function serializeError(err: unknown): Partial<LogEvent> {
	if (!err || typeof err !== "object") {
		return {};
	}

	const error = err as {
		name?: unknown;
		message?: unknown;
		code?: unknown;
	};

	let message = typeof error.message === "string" ? error.message : "";

	message = redactSensitive(message);

	if (message.length > MAX_ERROR_MESSAGE_LENGTH) {
		message = message.slice(0, MAX_ERROR_MESSAGE_LENGTH) + "...";
	}

	return {
		errorName:
			typeof error.name === "string"
				? error.name.slice(0, 64)
				: undefined,
		errorCode:
			typeof error.code === "string" || typeof error.code === "number"
				? String(error.code).slice(0, 32)
				: undefined,
		errorMessage: message,
	};
}

function baseLog(level: LogLevel, event: LogInput): void {
	const log: LogEvent = {
		timestamp: new Date().toISOString(),
		level,
		service: SERVICE_NAME,
		component: event.component,
		event: event.event,
		message: redactSensitive(event.message).slice(
			0,
			MAX_ERROR_MESSAGE_LENGTH,
		),
		...(event.requestId && { requestId: event.requestId }),
		...(event.method && { method: event.method }),
		...(event.route && { route: event.route }),
		...(typeof event.statusCode === "number" && {
			statusCode: event.statusCode,
		}),
		...(typeof event.durationMs === "number" && {
			durationMs: event.durationMs,
		}),
		...(event.outcome && { outcome: event.outcome }),
		...(event.monitorId && { monitorId: event.monitorId }),
		...(event.generation && { generation: event.generation }),
		...(typeof event.latencyMs === "number" && { latencyMs: event.latencyMs }),
		...(event.notificationId && { notificationId: event.notificationId }),
		...(event.incidentId && { incidentId: event.incidentId }),
		...(event.eventType && { eventType: event.eventType }),
		...(typeof event.staleCount === "number" && { staleCount: event.staleCount }),
		...(typeof event.enqueuedCount === "number" && { enqueuedCount: event.enqueuedCount }),
		...(typeof event.failedCount === "number" && { failedCount: event.failedCount }),
		...(typeof event.dueCount === "number" && { dueCount: event.dueCount }),
		...(event.signal && { signal: event.signal }),
		...(typeof event.attempted === "number" && {
			attempted: event.attempted,
		}),
		...(event.stage && { stage: event.stage }),
		...(event.redisStatus && { redisStatus: event.redisStatus }),
		...(typeof event.redisReady === "boolean" && {
			redisReady: event.redisReady,
		}),
		...(typeof event.reconnectDelayMs === "number" && {
			reconnectDelayMs: event.reconnectDelayMs,
		}),
		...(event.jobId && { jobId: event.jobId }),
		...(typeof event.attemptCount === "number" && {
			attemptCount: event.attemptCount,
		}),
		...(event.deliveryOutcome && {
			deliveryOutcome: event.deliveryOutcome,
		}),
	};

	Object.assign(log, level === "error" ? serializeError(event.error) : {});

	console[level === "error" ? "error" : "log"](safeStringify(log));
}

export const logger = {
	debug(event: LogInput): void {
		baseLog("debug", event);
	},

	info(event: LogInput): void {
		baseLog("info", event);
	},

	warn(event: LogInput): void {
		baseLog("warn", event);
	},

	error(event: LogInput): void {
		baseLog("error", event);
	},
};
