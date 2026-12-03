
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

        console.log(
                `[Email Worker] Marked ${result.count} stale SENDING notifications as DELIVERY_UNKNOWN`,
        );

        return result.count;
}

export async function enqueuePendingNotifications(
        batchSize = 500,
        enqueueFn?: (notificationId: string) => Promise<void>,
): Promise<number> {
        // Load BullMQ only when the local queue recovery path is used.
        const enqueue =
                enqueueFn ??
                (await import("../queues/notification.queue")).enqueueNotification;

        let cursor: string | undefined;
        let totalRecovered = 0;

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
                        await enqueue(notification.id);
                }

                totalRecovered += pendingNotifications.length;
                cursor = pendingNotifications[pendingNotifications.length - 1].id;

                if (pendingNotifications.length < batchSize) {
                        break;
                }
        }

        console.log(
                `[Email Worker] Recovered ${totalRecovered} pending notifications`,
        );

        return totalRecovered;
}
