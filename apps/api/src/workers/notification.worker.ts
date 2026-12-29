import { logger } from "../utils/logger";
import { Worker } from "bullmq";

import { redisConnection } from "../config/redis";
import { prisma } from "../config/database";

import {
	notificationQueue,
	type NotificationJobData,
} from "../queues/notification.queue";

import { processNotification } from "./notification.processor";
import {
	enqueuePendingNotifications,
	recoverStaleSendingNotifications,
} from "./notification-recovery";
import {
	closeEmailTransport,
	verifyEmailConnection,
} from "../services/email.service";
import { handleNotificationFailure } from "./notification-failure.handler";

const WORKER_CLOSE_TIMEOUT_MS = 15_000;
const CLEANUP_TIMEOUT_MS = 5_000;

let worker: Worker<NotificationJobData> | undefined;
let shuttingDown = false;

function withTimeout<T>(
	promise: Promise<T>,
	ms: number,
	label: string,
): Promise<T> {
	let timer: ReturnType<typeof setTimeout>;

	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			reject(new Error(`${label} timed out after ${ms}ms`));
		}, ms);

		timer.unref();
	});

	return Promise.race([promise, timeout]).finally(() => {
		clearTimeout(timer);
	});
}

async function closeStartupResources(): Promise<void> {
	await withTimeout(
		notificationQueue.close(),
		CLEANUP_TIMEOUT_MS,
		"notificationQueue.close()",
	);

	closeEmailTransport();

	await withTimeout(
		prisma.$disconnect(),
		CLEANUP_TIMEOUT_MS,
		"prisma.$disconnect()",
	);
}

async function shutdown(signal: string): Promise<void> {
	if (shuttingDown) {
		logger.info({
			component: "notification-worker",
			event: "worker.shutdown.already_in_progress",
			message: "Shutdown already in progress",
		});
		return;
	}

	shuttingDown = true;

	logger.info({
		component: "notification-worker",
		event: "worker.shutdown.started",
		message: `Notification worker received ${signal}`,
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
					component: "notification-worker",
					event: "worker.shutdown.graceful_failed",
					message:
						"Graceful shutdown failed; exiting without closing dependencies",
					error,
				});

				process.exit(1);
				return;
			}
		}

		await withTimeout(
			notificationQueue.close(),
			CLEANUP_TIMEOUT_MS,
			"notificationQueue.close()",
		);

		closeEmailTransport();

		await withTimeout(
			prisma.$disconnect(),
			CLEANUP_TIMEOUT_MS,
			"prisma.$disconnect()",
		);

		logger.info({
			component: "notification-worker",
			event: "worker.shutdown.completed",
			message: "Notification worker shutdown completed",
		});

		process.exit(0);
	} catch (error) {
		logger.error({
			component: "notification-worker",
			event: "worker.shutdown.failed",
			message: "Notification worker shutdown failed",
			error,
		});

		process.exit(1);
	}
}
process.on("SIGINT", () => {
	void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
	void shutdown("SIGTERM");
});

async function main(): Promise<void> {
	try {
		await verifyEmailConnection();
		logger.info({
			component: "notification-worker",
			event: "worker.smtp.verified",
			message: "SMTP connection verified",
		});
	} catch (error) {
		logger.warn({
			component: "notification-worker",
			event: "worker.smtp.unavailable",
			message: "SMTP unavailable; notification worker will start anyway",
			error,
		});
	}

	await recoverStaleSendingNotifications();
	await enqueuePendingNotifications();

	worker = new Worker<NotificationJobData>(
		"email-notifications",
		async (job) => {
			try {
				await processNotification(job.data);
			} catch (error) {
				await handleNotificationFailure(job.data.notificationId, error);
			}
		},
		{
			connection: redisConnection,
			concurrency: 5,
		},
	);

	worker.on("ready", () => {
		logger.info({
			component: "notification-worker",
			event: "worker.ready",
			message: "Notification worker is ready",
		});
	});

	worker.on("completed", () => {
		logger.info({
			component: "notification-worker",
			event: "job.completed",
			message: "Notification job completed",
		});
	});

	worker.on("failed", (_job, error) => {
		logger.error({
			component: "notification-worker",
			event: "job.failed",
			message: "Notification job failed",
			error,
		});
	});

	worker.on("error", (error) => {
		logger.error({
			component: "notification-worker",
			event: "worker.runtime_error",
			message: "Notification worker encountered a runtime error",
			error,
		});
	});
}

main().catch(async (error) => {
	logger.error({
		component: "notification-worker",
		event: "worker.startup.failed",
		message: "Notification worker startup failed",
		error,
	});

	try {
		await closeStartupResources();
	} catch (cleanupError) {
		logger.error({
			component: "notification-worker",
			event: "worker.startup.cleanup_failed",
			message: "Notification worker startup cleanup failed",
			error: cleanupError,
		});
	}

	process.exit(1);
});
