import { performance } from "node:perf_hooks";
import { logger } from "../utils/logger";
import { prisma } from "../config/database";
import { closeEmailTransport } from "../services/email.service";
import { processNotification } from "./notification.processor";
import { handleNotificationFailure } from "./notification-failure.handler";
import { recoverStaleSendingNotifications } from "./notification-recovery";

const BATCH_SIZE = 500;
const CONCURRENCY = 5;

async function processBatch(notificationIds: string[]): Promise<void> {
	let nextIndex = 0;

	async function worker(): Promise<void> {
		while (nextIndex < notificationIds.length) {
			const index = nextIndex++;
			const notificationId = notificationIds[index];

			try {
				await processNotification({ notificationId });
			} catch (error) {
				try {
					await handleNotificationFailure(notificationId, error);
				} catch (handlingError) {
					// Retryable failures are rethrown by the
					// existing handler after resetting PENDING.
					logger.error({
						component: "notification-runner",
						event: "notification.run.failure_handling_failed",
						message: "Notification failure handling failed",
						notificationId,
						error: handlingError,
					});
				}
			}
		}
	}

	await Promise.all(
		Array.from(
			{
				length: Math.min(CONCURRENCY, notificationIds.length),
			},
			() => worker(),
		),
	);
}

async function main(): Promise<void> {
	const startedAt = performance.now();

	logger.info({
		component: "notification-runner",
		event: "notification.run.started",
		message: "Scheduled notification run started",
	});

	try {
		const requiredSmtpSettings = [
			"SMTP_HOST",
			"SMTP_USER",
			"SMTP_PASS",
			"NOTIFICATION_FROM",
		];

		const missingSmtpSettings = requiredSmtpSettings.filter(
			(key) => !process.env[key]?.trim(),
		);

		if (missingSmtpSettings.length > 0) {
			logger.warn({
				component: "notification-runner",
				event: "notification.run.skipped",
				message: "Scheduled notification run skipped because SMTP settings are missing",
			});
			return;
		}

		await recoverStaleSendingNotifications();

		// Take one bounded snapshot. Do not repeatedly query PENDING
		// because retryable failures may return to PENDING in this run.
		const pendingNotifications = await prisma.notification.findMany({
			where: {
				status: "PENDING",
			},
			select: {
				id: true,
			},
			take: BATCH_SIZE,
			orderBy: [{ createdAt: "asc" }, { id: "asc" }],
		});

		const notificationIds = pendingNotifications.map(
			(notification) => notification.id,
		);

		logger.info({
			component: "notification-runner",
			event: "notification.run.pending_notifications_found",
			message: "Pending notifications retrieved",
			dueCount: notificationIds.length,
		});

		await processBatch(notificationIds);

		logger.info({
			component: "notification-runner",
			event: "notification.run.completed",
			message: "Scheduled notification run completed",
			dueCount: notificationIds.length,
			durationMs: Math.round(performance.now() - startedAt),
		});
	} finally {
		closeEmailTransport();
		await prisma.$disconnect();
	}
}

main().catch((error) => {
	logger.error({
		component: "notification-runner",
		event: "notification.run.fatal_error",
		message: "Scheduled notification run failed",
		error,
	});
	process.exitCode = 1;
});
