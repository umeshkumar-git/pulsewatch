import { Worker } from "bullmq";
import { logger } from "../utils/logger";

import { redisConnection, closeRedisClient } from "../config/redis";
import { prisma } from "../config/database";

import {
	monitorQueue,
	scheduleMonitorCheck,
	type MonitorJobData,
} from "../queues/monitor.queue";

import { notificationQueue } from "../queues/notification.queue";
import { processMonitorCheck } from "./monitor.processor";

const WORKER_CLOSE_TIMEOUT_MS = 15_000;

let worker: Worker<MonitorJobData> | undefined;
let shuttingDown = false;

function withTimeout<T>(
	promise: Promise<T>,
	ms: number,
	label: string,
): Promise<T> {
	let timer: ReturnType<typeof setTimeout>;

	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error(`${label} timed out after ${ms}ms`)),
			ms,
		);
		timer.unref();
	});

	return Promise.race([promise, timeout]).finally(() => {
		clearTimeout(timer);
	});
}

/**
 * Restore recurring schedules for all enabled monitors.
 *
 * upsertJobScheduler is idempotent:
 * - Creates missing schedules.
 * - Updates schedules when the interval changes.
 */
async function reconcileMonitorSchedulers(): Promise<void> {
	logger.info({
		component: "monitor-worker",
		event: "monitor.scheduler_reconciliation.started",
		message: "Monitor scheduler reconciliation started",
	});

	const monitors = await prisma.monitor.findMany({
		where: {
			enabled: true,
		},
		select: {
			id: true,
			intervalSeconds: true,
		},
	});

	let reconciled = 0;

	for (const monitor of monitors) {
		await scheduleMonitorCheck(monitor.id, monitor.intervalSeconds);

		reconciled++;

		logger.debug({
			component: "monitor-worker",
			event: "monitor.scheduler.restored",
			message: "Monitor scheduler restored",
			monitorId: monitor.id,
		});
	}

	logger.info({
		component: "monitor-worker",
		event: "monitor.scheduler_reconciliation.completed",
		message: "Monitor scheduler reconciliation completed",
		dueCount: reconciled,
	});
}

/**
 * Start the worker only after scheduler reconciliation succeeds.
 */
async function startWorker(): Promise<void> {
	await reconcileMonitorSchedulers();

	if (shuttingDown) {
		return;
	}

	worker = new Worker<MonitorJobData>(
		"monitor-checks",
		async (job) => {
			if (job.name !== "check-monitor") {
				throw new Error(`Unknown job type: ${job.name}`);
			}

			await processMonitorCheck(job.data);
		},
		{
			connection: redisConnection,
			concurrency: 10,
		},
	);

	worker.on("ready", () => {
		logger.info({
			component: "monitor-worker",
			event: "monitor.worker.ready",
			message: "Monitoring worker is ready",
		});
	});

	worker.on("active", () => {
		logger.debug({
			component: "monitor-worker",
			event: "monitor.job.started",
			message: "Monitor job started",
		});
	});

	worker.on("completed", () => {
		logger.debug({
			component: "monitor-worker",
			event: "monitor.job.completed",
			message: "Monitor job completed",
		});
	});

	worker.on("failed", (_job, error) => {
		logger.error({
			component: "monitor-worker",
			event: "monitor.job.failed",
			message: "Monitor job failed",
			error,
		});
	});

	worker.on("error", (error) => {
		logger.error({
			component: "monitor-worker",
			event: "monitor.worker.error",
			message: "Monitoring worker encountered an error",
			error,
		});
	});
}

/**
 * Gracefully shut down the worker.
 *
 * If active jobs cannot drain within the deadline, terminate the process
 * without closing shared connections underneath potentially active work.
 */
async function shutdown(signal: string): Promise<void> {
	if (shuttingDown) {
		return;
	}

	shuttingDown = true;

	logger.info({
		component: "monitor-worker",
		event: "monitor.worker.shutdown_started",
		message: `Monitoring worker shutdown started (${signal})`,
	});

	try {
		if (worker) {
			try {
				await withTimeout(
					worker.close(),
					WORKER_CLOSE_TIMEOUT_MS,
					"worker.close()",
				);
			} catch (error) {
				logger.error({
					component: "monitor-worker",
					event: "monitor.worker.graceful_close_failed",
					message:
						"Worker could not close gracefully; exiting without closing dependencies",
					error,
				});

				process.exit(1);
				return;
			}
		}

		await monitorQueue.close();
		await notificationQueue.close();
		await closeRedisClient();
		await prisma.$disconnect();

		logger.info({
			component: "monitor-worker",
			event: "monitor.worker.shutdown_completed",
			message: "Monitoring worker shutdown completed",
		});

		process.exit(0);
	} catch (error) {
		logger.error({
			component: "monitor-worker",
			event: "monitor.worker.shutdown_failed",
			message: "Monitoring worker shutdown failed",
			error,
		});

		process.exit(1);
	}
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

startWorker().catch(async (error: unknown) => {
	logger.error({
		component: "monitor-worker",
		event: "monitor.worker.startup_failed",
		message: "Monitoring worker startup failed; worker was not started",
		error,
	});

	try {
		await monitorQueue.close();
		await notificationQueue.close();
		await closeRedisClient();
		await prisma.$disconnect();
	} catch (cleanupError) {
		logger.error({
			component: "monitor-worker",
			event: "monitor.worker.startup_cleanup_failed",
			message: "Monitoring worker startup cleanup failed",
			error: cleanupError,
		});
	}

	process.exit(1);
});
