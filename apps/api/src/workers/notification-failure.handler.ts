import { logger } from "../utils/logger";

import { prisma } from "../config/database";
import { classifyEmailError } from "../services/email-error.classifier";

const MAX_NOTIFICATION_ATTEMPTS = 5;

export async function handleNotificationFailure(
        notificationId: string,
        error: unknown,
): Promise<void> {
        const outcome = classifyEmailError(error);

        const errorMessage =
                error instanceof Error
                        ? error.message.slice(0, 500)
                        : "Email delivery failed";

        const notification = await prisma.notification.findUnique({
                where: { id: notificationId },
                select: { attemptCount: true },
        });

        if (!notification) {
                logger.warn({
			component: "notification-failure-handler",
			event: "notification.failure.not_found",
			message: "Notification no longer exists",
			notificationId,
		});
                return;
        }

        let status: "PENDING" | "FAILED" | "DELIVERY_UNKNOWN";

        if (outcome === "UNKNOWN") {
                status = "DELIVERY_UNKNOWN";
        } else if (outcome === "FAILED") {
                status = "FAILED";
        } else {
                status =
                        notification.attemptCount < MAX_NOTIFICATION_ATTEMPTS
                                ? "PENDING"
                                : "FAILED";
        }

        const result = await prisma.notification.updateMany({
                where: {
                        id: notificationId,
                        status: "SENDING",
                },
                data: {
                        status,
                        errorMessage,
                },
        });

        if (result.count === 0) {
                logger.warn({
			component: "notification-failure-handler",
			event: "notification.failure.not_sending",
			message: "Could not update notification because it is no longer SENDING",
			notificationId,
			attemptCount: notification.attemptCount,
			deliveryOutcome: outcome,
		});
                return;
        }

        if (status === "DELIVERY_UNKNOWN") {
                logger.error({
			component: "notification-failure-handler",
			event: "notification.failure.delivery_unknown",
			message: "Delivery outcome unknown; manual reconciliation required",
			notificationId,
			attemptCount: notification.attemptCount,
			deliveryOutcome: outcome,
			error,
		});
                return;
        }

        if (status === "PENDING") {
	logger.warn({
		component: "notification-failure-handler",
		event: "notification.failure.retry_scheduled",
		message: "Notification returned to PENDING for retry",
		notificationId,
		attemptCount: notification.attemptCount,
		deliveryOutcome: outcome,
		error,
	});

                throw error;
        }

        logger.error({
		component: "notification-failure-handler",
		event: "notification.failure.marked_failed",
		message: "Notification marked FAILED",
		notificationId,
		error,
		attemptCount: notification.attemptCount,
		deliveryOutcome: outcome,
	});
}
