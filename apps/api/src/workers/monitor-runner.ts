import { performance } from "node:perf_hooks";
import { logger } from "../utils/logger";
import { prisma } from "../config/database";
import { closeRedisClient } from "../config/redis";
import { processMonitorCheck } from "./monitor.processor";

export const BATCH_SIZE = 100;
export const CONCURRENCY = 5;
export const RUN_SOFT_DEADLINE_MS = 210_000;
export const RUN_HARD_DEADLINE_MS = 255_000;

export interface RunBatchOptions {
	concurrency?: number;
	softDeadlineMs?: number;
	hardDeadlineMs?: number;
	softDeadlineAt?: number;
	hardDeadlineAt?: number;
	shouldStop?: () => boolean;
	onHardDeadline?: () => void;
	hardDeadlineManagedExternally?: boolean;
}

export interface RunBatchResult {
	attempted: number;
	stoppedEarly: boolean;
	timedOut: boolean;
}

export async function processBatch(
	monitorIds: string[],
	options: RunBatchOptions = {},
): Promise<RunBatchResult> {
	const concurrency = options.concurrency ?? CONCURRENCY;
	const softDeadlineAt =
		options.softDeadlineAt ??
		Date.now() + (options.softDeadlineMs ?? RUN_SOFT_DEADLINE_MS);
	const hardDeadlineAt =
		options.hardDeadlineAt ??
		Date.now() + (options.hardDeadlineMs ?? RUN_HARD_DEADLINE_MS);
	const onHardDeadline = options.onHardDeadline ?? (() => process.exit(1));

	let nextIndex = 0;
	let attempted = 0;
	let softDeadlineReached = Date.now() >= softDeadlineAt;
	let hardDeadlineReached = false;

	const softTimer = setTimeout(
		() => {
			softDeadlineReached = true;
			logger.warn({
				component: "monitor-runner",
				event: "monitor.run.soft_deadline_reached",
				message: "Soft deadline reached; stopping new monitor claims",
			});
		},
		Math.max(0, softDeadlineAt - Date.now()),
	);

	const hardTimer = options.hardDeadlineManagedExternally
		? undefined
		: setTimeout(
				() => {
					hardDeadlineReached = true;
					softDeadlineReached = true;

					logger.error({
						component: "monitor-runner",
						event: "monitor.run.hard_deadline_exceeded",
						message: "Hard deadline exceeded; terminating process",
					});

					onHardDeadline();
				},
				Math.max(0, hardDeadlineAt - Date.now()),
			);

	softTimer.unref();
	hardTimer?.unref();

	const isStopping = () =>
		softDeadlineReached ||
		Date.now() >= softDeadlineAt ||
		(options.shouldStop?.() ?? false);

	async function worker(): Promise<void> {
		while (nextIndex < monitorIds.length && !isStopping()) {
			const monitorId = monitorIds[nextIndex++];
			attempted++;

			try {
				await processMonitorCheck({ monitorId }, undefined, {
					onlyIfDue: true,
				});
			} catch (error) {
				logger.error({
					component: "monitor-runner",
					event: "monitor.run.check_failed",
					message: "Scheduled monitor check failed",
					monitorId,
					error,
				});
			}
		}
	}

	try {
		await Promise.all(
			Array.from(
				{ length: Math.min(concurrency, monitorIds.length) },
				() => worker(),
			),
		);

		return {
			attempted,
			stoppedEarly: isStopping() && attempted < monitorIds.length,
			timedOut: hardDeadlineReached,
		};
	} finally {
		clearTimeout(softTimer);

		if (hardTimer) {
			clearTimeout(hardTimer);
		}
	}
}

export async function main(): Promise<void> {
	const startedAt = performance.now();
	const softDeadlineAt = Date.now() + RUN_SOFT_DEADLINE_MS;
	const hardDeadlineAt = Date.now() + RUN_HARD_DEADLINE_MS;

	let sig: string | null = null;
	let hardDeadlineTriggered = false;

	logger.info({
		component: "monitor-runner",
		event: "monitor.run.started",
		message: "Scheduled monitor run started",
	});

	const onSig = (signal: string) => {
		if (!sig) {
			sig = signal;

			logger.warn({
				component: "monitor-runner",
				event: "monitor.run.shutdown_signal_received",
				message:
					"Shutdown signal received; draining active monitor checks",
				signal,
			});
		}
	};

	const onInt = () => onSig("SIGINT");
	const onTerm = () => onSig("SIGTERM");

	const softTimer = setTimeout(() => {
		logger.warn({
			component: "monitor-runner",
			event: "monitor.run.soft_deadline_reached",
			message:
				"Soft deadline reached; no new monitor claims will be started",
		});
	}, RUN_SOFT_DEADLINE_MS);

	const hardTimer = setTimeout(() => {
		hardDeadlineTriggered = true;

		logger.error({
			component: "monitor-runner",
			event: "monitor.run.hard_deadline_exceeded",
			message: "Hard deadline exceeded; terminating process",
		});

		process.exit(1);
	}, RUN_HARD_DEADLINE_MS);

	softTimer.unref();
	hardTimer.unref();

	process.once("SIGINT", onInt);
	process.once("SIGTERM", onTerm);

	try {
		const now = new Date();

		const due = await prisma.monitor.findMany({
			where: {
				enabled: true,
				OR: [{ nextCheckAt: null }, { nextCheckAt: { lte: now } }],
			},
			select: {
				id: true,
			},
			take: BATCH_SIZE,
			orderBy: [{ nextCheckAt: "asc" }, { id: "asc" }],
		});

		const ids = due.map((monitor) => monitor.id);

		logger.info({
			component: "monitor-runner",
			event: "monitor.run.due_monitors_found",
			message: "Due monitors retrieved",
			dueCount: ids.length,
		});

		const result = await processBatch(ids, {
			softDeadlineAt,
			hardDeadlineAt,
			hardDeadlineManagedExternally: true,
			shouldStop: () => sig !== null,
			onHardDeadline: () => {
				hardDeadlineTriggered = true;
				process.exit(1);
			},
		});

		if (result.stoppedEarly) {
			logger.warn({
				component: "monitor-runner",
				event: "monitor.run.stopped_early",
				message:
					"Scheduled monitor run stopped before all monitors were attempted",
				attempted: result.attempted,
				dueCount: ids.length,
			});

			return;
		}

		logger.info({
			component: "monitor-runner",
			event: "monitor.run.completed",
			message: "Scheduled monitor run completed",
			attempted: result.attempted,
			dueCount: ids.length,
			durationMs: Math.round(performance.now() - startedAt),
		});
	} finally {
		clearTimeout(softTimer);
		clearTimeout(hardTimer);

		process.off("SIGINT", onInt);
		process.off("SIGTERM", onTerm);

		if (!hardDeadlineTriggered) {
			await closeRedisClient();
			await prisma.$disconnect();
		}
	}
}

if (require.main === module) {
	main().catch((error) => {
		logger.error({
			component: "monitor-runner",
			event: "monitor.run.fatal_error",
			message: "Scheduled monitor runner failed",
			error,
		});

		process.exitCode = 1;
	});
}
