import { performance } from "node:perf_hooks";
import { logger } from "../utils/logger";
import { prisma } from "../config/database";
import { closeRedisClient } from "../config/redis";
import { processMonitorCheck } from "./monitor.processor";

const BATCH_SIZE = 100;
const CONCURRENCY = 5;

async function processBatch(monitorIds: string[]): Promise<void> {
	let nextIndex = 0;

	async function worker(): Promise<void> {
		while (nextIndex < monitorIds.length) {
			const index = nextIndex++;
			const monitorId = monitorIds[index];

			try {
				await processMonitorCheck(
					{ monitorId },
					undefined,
					{ onlyIfDue: true },
				);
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

	await Promise.all(
		Array.from(
			{ length: Math.min(CONCURRENCY, monitorIds.length) },
			() => worker(),
		),
	);
}

async function main(): Promise<void> {
	const startedAt = performance.now();

	logger.info({
		component: "monitor-runner",
		event: "monitor.run.started",
		message: "Scheduled monitor run started",
	});

	try {
		const now = new Date();

		const dueMonitors = await prisma.monitor.findMany({
			where: {
				enabled: true,
				OR: [
					{ nextCheckAt: null },
					{ nextCheckAt: { lte: now } },
				],
			},
			select: {
				id: true,
			},
			take: BATCH_SIZE,
			orderBy: [
				{ nextCheckAt: "asc" },
				{ id: "asc" },
			],
		});

		const monitorIds = dueMonitors.map((monitor) => monitor.id);

		logger.info({
			component: "monitor-runner",
			event: "monitor.run.due_monitors_found",
			message: "Due monitors retrieved",
			dueCount: monitorIds.length,
		});

		await processBatch(monitorIds);

		logger.info({
			component: "monitor-runner",
			event: "monitor.run.completed",
			message: "Scheduled monitor run completed",
			dueCount: monitorIds.length,
			durationMs: Math.round(performance.now() - startedAt),
		});
	} finally {
		await closeRedisClient();
		await prisma.$disconnect();
	}
}

main().catch((error) => {
	logger.error({
		component: "monitor-runner",
		event: "monitor.run.fatal_error",
		message: "Scheduled monitor runner failed",
		error,
	});
	process.exitCode = 1;
});