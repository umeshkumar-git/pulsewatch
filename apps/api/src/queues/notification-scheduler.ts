import { env } from "../config/env";

type BullMQModule = typeof import("./notification.queue");

let notificationQueueModulePromise: Promise<BullMQModule> | undefined;

async function getBullMQModule(): Promise<BullMQModule | null> {
	if (env.NOTIFICATION_DELIVERY_MODE !== "bullmq") {
		return null;
	}

	notificationQueueModulePromise ??= import("./notification.queue");

	return notificationQueueModulePromise;
}

export async function enqueueNotification(
	notificationId: string,
): Promise<void> {
	const queue = await getBullMQModule();

	if (!queue) {
		return;
	}

	await queue.enqueueNotification(notificationId);
}

export async function closeNotificationScheduler(): Promise<void> {
	if (!notificationQueueModulePromise) {
		return;
	}

	const queue = await notificationQueueModulePromise;

	await queue.notificationQueue.close();

	notificationQueueModulePromise = undefined;
}
