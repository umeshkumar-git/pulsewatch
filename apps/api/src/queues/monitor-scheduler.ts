import { env } from "../config/env";

type BullMQModule = typeof import("./monitor.queue");

let monitorQueueModulePromise: Promise<BullMQModule> | undefined;

async function getBullMQModule(): Promise<BullMQModule | null> {
	if (env.MONITOR_SCHEDULER_MODE !== "bullmq") {
		return null;
	}

	monitorQueueModulePromise ??= import("./monitor.queue");

	return monitorQueueModulePromise;
}

export async function scheduleMonitorCheck(
	monitorId: string,
	intervalSeconds: number,
): Promise<void> {
	const queue = await getBullMQModule();

	if (!queue) {
		return;
	}

	await queue.scheduleMonitorCheck(monitorId, intervalSeconds);
}

export async function unscheduleMonitorCheck(monitorId: string): Promise<void> {
	const queue = await getBullMQModule();

	if (!queue) {
		return;
	}

	await queue.unscheduleMonitorCheck(monitorId);
}

export async function closeMonitorScheduler(): Promise<void> {
	if (!monitorQueueModulePromise) {
		return;
	}

	const queue = await monitorQueueModulePromise;

	await queue.monitorQueue.close();

	monitorQueueModulePromise = undefined;
}
