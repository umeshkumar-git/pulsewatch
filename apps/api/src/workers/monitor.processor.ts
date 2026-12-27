import { logger } from "../utils/logger";
import { evaluateMonitorState } from "./monitor-state";
import { enqueueNotification } from "../queues/notification-scheduler";
import type { LookupAddress, LookupOptions } from "node:dns";
import http from "node:http";
import https from "node:https";
import { performance } from "node:perf_hooks";

import ipaddr from "ipaddr.js";

import { prisma } from "../config/database";
import {
	normalizeHostname,
	resolveSafeAddress,
} from "../modules/monitors/monitor-url";

import { acquireMonitorLock } from "./monitor-lock";
import type { MonitorJobData } from "../queues/monitor.queue";

const MAX_RESPONSE_BODY_BYTES = 64 * 1024;
const TRANSACTION_MAX_WAIT_MS = 5_000;
const TRANSACTION_TIMEOUT_MS = 10_000;

export interface HttpCheckResult {
	success: boolean;
	statusCode: number | null;
	latencyMs: number;
	errorMessage: string | null;
}

type HttpCheckFunction = (
	url: string,
	method: "GET" | "HEAD",
	timeoutMs: number,
) => Promise<HttpCheckResult>;

export async function processMonitorCheck(
	data: MonitorJobData,
	checkHttp: HttpCheckFunction = performHttpCheck,
	options: { onlyIfDue?: boolean } = {},
) {
	const lock = await acquireMonitorLock(data.monitorId);

	// Another worker is already checking this monitor.
	if (!lock) {
		logger.info({
			component: "monitor",
			event: "monitor.check.skipped",
			message: "Monitor check skipped because another worker holds the lock",
			monitorId: data.monitorId,
		});
		return;
	}

	try {
		const monitor = await prisma.monitor.findUnique({
			where: {
				id: data.monitorId,
			},
		});

		if (!monitor || !monitor.enabled) {
			return;
		}

		// Scheduled cloud runs must not check monitors that were
		// rescheduled after the runner selected them.
		if (
			options.onlyIfDue &&
			monitor.nextCheckAt &&
			monitor.nextCheckAt.getTime() > Date.now()
		) {
			logger.info({
				component: "monitor",
				event: "monitor.check.not_due",
				message: "Monitor check skipped because it is not due",
				monitorId: monitor.id,
			});
			return;
		}

		// Verify Redis lock ownership before claiming a generation.
		if (!(await lock.assertOwned())) {
			return;
		}

		// Claim a new generation before starting the HTTP request.
		const generations = await prisma.$transaction(
			async (tx) => {
				return tx.$queryRaw<{ check_generation: bigint }[]>`
					UPDATE monitors
					SET check_generation = check_generation + 1
					WHERE id = ${monitor.id}::uuid
					  AND enabled = true
					RETURNING check_generation
				`;
			},
			{
				maxWait: TRANSACTION_MAX_WAIT_MS,
				timeout: TRANSACTION_TIMEOUT_MS,
			},
		);

		if (generations.length === 0) {
			return;
		}

		const generation = generations[0].check_generation;

		logger.info({
			component: "monitor",
			event: "monitor.check.started",
			message: "Monitor check started",
			monitorId: monitor.id,
			generation: String(generation),
		});

		const result = await checkHttp(
			monitor.url,
			monitor.method,
			monitor.timeoutMs,
		);

		// Do not save a result if this worker lost its Redis lock.
		if (!(await lock.assertOwned())) {
			logger.warn({
				component: "monitor",
				event: "monitor.check.result_discarded",
				message: "Monitor result discarded because lock ownership was lost",
				monitorId: monitor.id,
				generation: String(generation),
			});
			return;
		}

		// Save the result only if this is still the latest generation.
		const notificationIds = await prisma.$transaction(
			async (tx) => {
				const createdNotificationIds: string[] = [];

				const lockedMonitors = await tx.$queryRaw<{ id: string }[]>`
					SELECT id
					FROM monitors
					WHERE id = ${monitor.id}::uuid
					FOR UPDATE
				`;

				if (lockedMonitors.length === 0) {
					return null;
				}

				const currentMonitor = await tx.monitor.findFirst({
					where: {
						id: monitor.id,
						enabled: true,
					},
				});

				if (
					!currentMonitor ||
					currentMonitor.checkGeneration !== generation
				) {
					logger.warn({
						component: "monitor",
						event: "monitor.check.stale_result",
						message: "Monitor result discarded because a newer generation exists",
						monitorId: monitor.id,
						generation: String(generation),
					});
					return null;
				}

				const checkedAt = new Date();

				const nextCheckAt = new Date(
					checkedAt.getTime() + currentMonitor.intervalSeconds * 1000,
				);

				await tx.checkResult.create({
					data: {
						monitorId: monitor.id,
						statusCode: result.statusCode,
						latencyMs: result.latencyMs,
						success: result.success,
						errorMessage: result.errorMessage,
						checkedAt,
					},
				});

				const requiredChecks = Math.max(
					currentMonitor.failureThreshold,
					currentMonitor.recoveryThreshold,
				);

				const recentResults = await tx.checkResult.findMany({
					where: {
						monitorId: monitor.id,
					},
					orderBy: {
						checkedAt: "desc",
					},
					take: requiredChecks,
				});

				const state = evaluateMonitorState({
					currentStatus: currentMonitor.status,
					failureThreshold: currentMonitor.failureThreshold,
					recoveryThreshold: currentMonitor.recoveryThreshold,
					recentResults: recentResults.map((check) => check.success),
				});

				const { nextStatus, consecutiveCount } = state;

				await tx.monitor.update({
					where: {
						id: monitor.id,
					},
					data: {
						status: nextStatus,
						lastCheckedAt: checkedAt,
						nextCheckAt,
					},
				});

				const openIncident = await tx.incident.findFirst({
					where: {
						monitorId: monitor.id,
						status: "OPEN",
					},
				});

				const owner = await tx.user.findUnique({
					where: {
						id: currentMonitor.userId,
					},
					select: {
						email: true,
					},
				});

				if (nextStatus === "DOWN" && !openIncident) {
					const incident = await tx.incident.create({
						data: {
							monitorId: monitor.id,
							status: "OPEN",
							failureCount: consecutiveCount,
							startedAt: checkedAt,
						},
					});

					if (owner?.email) {
						const notification = await tx.notification.create({
							data: {
								incidentId: incident.id,
								channel: "EMAIL",
								eventType: "INCIDENT_OPENED",
								recipient: owner.email,
								status: "PENDING",
							},
						});

						createdNotificationIds.push(notification.id);
					}
				} else if (
					nextStatus === "DOWN" &&
					openIncident &&
					!result.success
				) {
					await tx.incident.update({
						where: {
							id: openIncident.id,
						},
						data: {
							failureCount: {
								increment: 1,
							},
						},
					});
				}

				if (
					nextStatus === "UP" &&
					currentMonitor.status === "DOWN" &&
					openIncident
				) {
					await tx.incident.update({
						where: {
							id: openIncident.id,
						},
						data: {
							status: "RESOLVED",
							resolvedAt: checkedAt,
						},
					});

					if (owner?.email) {
						const notification = await tx.notification.create({
							data: {
								incidentId: openIncident.id,
								channel: "EMAIL",
								eventType: "INCIDENT_RESOLVED",
								recipient: owner.email,
								status: "PENDING",
							},
						});

						createdNotificationIds.push(notification.id);
					}
				}

				return createdNotificationIds;
			},
			{
				maxWait: TRANSACTION_MAX_WAIT_MS,
				timeout: TRANSACTION_TIMEOUT_MS,
			},
		);

		if (notificationIds === null) {
			return;
		}

		// Enqueue notifications after the database transaction commits.
		for (const notificationId of notificationIds) {
			try {
				await enqueueNotification(notificationId);
			} catch (error) {
				logger.error({
					component: "monitor",
					event: "monitor.notification.enqueue_failed",
					message: "Failed to enqueue notification",
					monitorId: monitor.id,
					error,
				});
			}
		}

		logger.info({
			component: "monitor",
			event: "monitor.check.completed",
			message: result.success ? "Monitor check completed successfully" : "Monitor check completed with failure",
			monitorId: monitor.id,
			generation: String(generation),
			latencyMs: result.latencyMs,
		});
	} finally {
		try {
			await lock.release();
		} catch (error) {
			logger.error({
				component: "monitor",
				event: "monitor.lock.release_failed",
				message: "Failed to release monitor lock",
				monitorId: data.monitorId,
				error,
			});
		}
	}
}

export async function performHttpCheck(
	url: string,
	method: "GET" | "HEAD",
	timeoutMs: number,
): Promise<HttpCheckResult> {
	const startedAt = performance.now();

	try {
		const parsedUrl = new URL(url);

		if (!["http:", "https:"].includes(parsedUrl.protocol)) {
			throw new Error("UNSUPPORTED_URL_PROTOCOL");
		}

		if (parsedUrl.username || parsedUrl.password) {
			throw new Error("URL_CREDENTIALS_NOT_ALLOWED");
		}

		const hostname = normalizeHostname(parsedUrl.hostname);

		const pinned = await resolveSafeAddress(hostname);

		const statusCode = await new Promise<number>((resolve, reject) => {
			let settled = false;

			const finish = (error?: Error, status?: number) => {
				if (settled) return;

				settled = true;
				clearTimeout(timeout);

				if (error) {
					reject(error);
				} else {
					resolve(status!);
				}
			};

			const pinnedLookup = (
				_lookupHostname: string,
				lookupOptions:
					| LookupOptions
					| ((
							err: NodeJS.ErrnoException | null,
							address: string | LookupAddress[],
							family?: number,
					  ) => void),
				callback?: (
					err: NodeJS.ErrnoException | null,
					address: string | LookupAddress[],
					family?: number,
				) => void,
			) => {
				const cb =
					typeof lookupOptions === "function"
						? lookupOptions
						: callback;

				const opts =
					typeof lookupOptions === "function" ? {} : lookupOptions;

				if (typeof cb !== "function") {
					throw new Error(
						"Pinned DNS lookup requires a callback function",
					);
				}

				if (opts?.all) {
					cb(null, [
						{
							address: pinned.address,
							family: pinned.family,
						},
					]);
					return;
				}

				cb(null, pinned.address, pinned.family);
			};

			const requestOptions: https.RequestOptions = {
				hostname: pinned.address,
				family: pinned.family,
				lookup: pinnedLookup as https.RequestOptions["lookup"],
				port: parsedUrl.port
					? Number(parsedUrl.port)
					: parsedUrl.protocol === "https:"
						? 443
						: 80,
				path: `${parsedUrl.pathname}${parsedUrl.search}`,
				method,
				headers: {
					Host: parsedUrl.host,
					"User-Agent": "PulseWatch-Monitor/1.0",
					Accept: "*/*",
				},
				agent: false,
				rejectUnauthorized: true,

				// Keep TLS certificate verification tied to the
				// original hostname, not the pinned IP address.
				...(parsedUrl.protocol === "https:" && !ipaddr.isValid(hostname)
					? { servername: hostname }
					: {}),
			};

			const onResponse = (response: http.IncomingMessage) => {
				const code = response.statusCode ?? 0;
				let receivedBytes = 0;

				response.on("data", (chunk: Buffer | string) => {
					if (settled) return;

					receivedBytes += Buffer.isBuffer(chunk)
						? chunk.length
						: Buffer.byteLength(chunk);

					if (receivedBytes > MAX_RESPONSE_BODY_BYTES) {
						finish(new Error("Response body exceeds 65536 bytes"));

						response.destroy();
					}
				});

				response.once("end", () => {
					finish(undefined, code);
				});

				response.once("error", (error) => {
					finish(error);
				});
			};

			const request =
				parsedUrl.protocol === "https:"
					? https.request(requestOptions, onResponse)
					: http.request(requestOptions, onResponse);

			// Covers connection, response headers and body completion.
			const timeout = setTimeout(() => {
				request.destroy(new Error("Request timed out"));
			}, timeoutMs);

			request.once("error", (error) => {
				finish(error);
			});

			request.end();
		});

		const latencyMs = Math.round(performance.now() - startedAt);

		const isSuccess = statusCode >= 200 && statusCode < 300;

		// Only 2xx responses are treated as successful; 3xx redirects are
		// intentionally marked unsuccessful because the redirect target is not verified.
		return {
			success: isSuccess,
			statusCode,
			latencyMs,
			errorMessage: isSuccess ? null : `HTTP ${statusCode}`,
		};
	} catch (error) {
		return {
			success: false,
			statusCode: null,
			latencyMs: Math.round(performance.now() - startedAt),
			errorMessage:
				error instanceof Error
					? error.message.slice(0, 500)
					: "Unknown network error",
		};
	}
}