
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
                console.warn(
                        `[Email Worker] Notification ${notificationId} no longer exists`,
                );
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
                console.warn(
                        `[Email Worker] Could not update ${notificationId}: it is no longer SENDING`,
                );
                return;
        }

        if (status === "DELIVERY_UNKNOWN") {
                console.error(
                        `[Email Worker] Delivery outcome unknown for ${notificationId}; manual reconciliation required`,
                );
                return;
        }

        if (status === "PENDING") {
                throw error;
        }

        console.error(
                `[Email Worker] Notification ${notificationId} marked FAILED: ${errorMessage}`,
        );
}
