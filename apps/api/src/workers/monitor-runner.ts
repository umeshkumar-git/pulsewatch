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
				console.error(
					`[Monitor Runner] Monitor ${monitorId} failed:`,
					error,
				);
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
	console.log("[Monitor Runner] Starting scheduled monitor run");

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

		console.log(
			`[Monitor Runner] Found ${monitorIds.length} due monitors`,
		);

		await processBatch(monitorIds);

		console.log("[Monitor Runner] Scheduled monitor run completed");
	} finally {
		await closeRedisClient();
		await prisma.$disconnect();
	}
}

main().catch((error) => {
	console.error("[Monitor Runner] Fatal error:", error);
	process.exitCode = 1;
});