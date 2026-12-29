import { logger } from "../utils/logger";
import { prisma } from "../config/database";

export async function recoverStaleSendingNotifications(
	now: Date = new Date(),
): Promise<number> {
	const staleBefore = new Date(now.getTime() - 2 * 60 * 1000);

	const result = await prisma.notification.updateMany({
		where: {
			status: "SENDING",
			attemptStartedAt: {
				lt: staleBefore,
			},
		},
		data: {
			status: "DELIVERY_UNKNOWN",
			errorMessage:
				"Worker stopped or timed out during SMTP delivery. Manual reconciliation required.",
		},
	});

	logger.warn({
		component: "notification-recovery",
		event: "notification.recovery.stale_marked",
		message: "Stale notifications marked as DELIVERY_UNKNOWN",
		staleCount: result.count,
	});

	return result.count;
}

export async function enqueuePendingNotifications(
	batchSize = 500,
	enqueueFn?: (notificationId: string) => Promise<void>,
): Promise<number> {
	const enqueue =
		enqueueFn ??
		(await import("../queues/notification.queue")).enqueueNotification;

	let cursor: string | undefined;
	let totalEnqueued = 0;
	let totalFailed = 0;

	while (true) {
		const pendingNotifications = await prisma.notification.findMany({
			where: {
				status: "PENDING",
			},
			select: {
				id: true,
			},
			take: batchSize,
			...(cursor
				? {
						cursor: { id: cursor },
						skip: 1,
					}
				: {}),
			orderBy: [{ createdAt: "asc" }, { id: "asc" }],
		});

		if (pendingNotifications.length === 0) {
			break;
		}

		for (const notification of pendingNotifications) {
			try {
				await enqueue(notification.id);
				totalEnqueued++;
			} catch (error) {
				totalFailed++;

				logger.error({
					component: "notification-recovery",
					event: "notification.recovery.enqueue_failed",
					message: "Could not enqueue pending notification",
					notificationId: notification.id,
					error,
				});
			}
		}

		cursor = pendingNotifications[pendingNotifications.length - 1].id;

		if (pendingNotifications.length < batchSize) {
			break;
		}
	}

	logger.info({
		component: "notification-recovery",
		event: "notification.recovery.completed",
		message: "Pending notification recovery completed",
		enqueuedCount: totalEnqueued,
		failedCount: totalFailed,
	});

	return totalEnqueued;
}
