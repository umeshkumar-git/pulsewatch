import { prisma } from "../config/database";
import { closeRedisClient } from "../config/redis";
import { processMonitorCheck } from "./monitor.processor";

export const BATCH_SIZE = 100;
export const CONCURRENCY = 5;
export const RUN_SOFT_DEADLINE_MS = 210_000;
export const RUN_HARD_DEADLINE_MS = 255_000;

export interface RunBatchOptions {
        concurrency?: number;
        softDeadlineMs?: number;
        hardDeadlineMs?: number;
        softDeadlineAt?: number;
        hardDeadlineAt?: number;
        shouldStop?: () => boolean;
        onHardDeadline?: () => void;
        hardDeadlineManagedExternally?: boolean;
}

export interface RunBatchResult {
        attempted: number;
        stoppedEarly: boolean;
        timedOut: boolean;
}

export async function processBatch(
        monitorIds: string[],
        options: RunBatchOptions = {},
): Promise<RunBatchResult> {
        const concurrency = options.concurrency ?? CONCURRENCY;
        const softDeadlineAt = options.softDeadlineAt ?? Date.now() + (options.softDeadlineMs ?? RUN_SOFT_DEADLINE_MS);
        const hardDeadlineAt = options.hardDeadlineAt ?? Date.now() + (options.hardDeadlineMs ?? RUN_HARD_DEADLINE_MS);
        const onHardDeadline = options.onHardDeadline ?? (() => process.exit(1));

        let nextIndex = 0;
        let attempted = 0;
        let softDeadlineReached = Date.now() >= softDeadlineAt;
        let hardDeadlineReached = false;

        const softTimer = setTimeout(() => {
                softDeadlineReached = true;
                console.warn("[Monitor Runner] Soft deadline reached; stopping new claims");
        }, Math.max(0, softDeadlineAt - Date.now()));

        const hardTimer = options.hardDeadlineManagedExternally ? undefined : setTimeout(() => {
                hardDeadlineReached = true;
                softDeadlineReached = true;
                console.error("[Monitor Runner] Hard deadline exceeded; terminating process");
                onHardDeadline();
        }, Math.max(0, hardDeadlineAt - Date.now()));

        softTimer.unref();
        hardTimer?.unref();

        const isStopping = () => softDeadlineReached || Date.now() >= softDeadlineAt || (options.shouldStop?.() ?? false);

        async function worker(): Promise<void> {
                while (nextIndex < monitorIds.length && !isStopping()) {
                        const monitorId = monitorIds[nextIndex++];
                        attempted++;
                        try {
                                await processMonitorCheck({ monitorId }, undefined, { onlyIfDue: true });
                        } catch (error) {
                                console.error(`[Monitor Runner] Monitor ${monitorId} failed:`, error);
                        }
                }
        }

        try {
                await Promise.all(Array.from({ length: Math.min(concurrency, monitorIds.length) }, () => worker()));
                return { attempted, stoppedEarly: isStopping() && attempted < monitorIds.length, timedOut: hardDeadlineReached };
        } finally {
                clearTimeout(softTimer);
                if (hardTimer) { clearTimeout(hardTimer); }
        }
}

export async function main(): Promise<void> {
        console.log("[Monitor Runner] Starting scheduled monitor run");
        const startedAt = Date.now();
        const softDeadlineAt = startedAt + RUN_SOFT_DEADLINE_MS;
        const hardDeadlineAt = startedAt + RUN_HARD_DEADLINE_MS;
        let sig: string | null = null;
        let hardDeadlineTriggered = false;

        const onSig = (signal: string) => {
                if (!sig) {
                        sig = signal;
                        console.warn(`[Monitor Runner] Received ${signal}; draining`);
                }
        };
        const onInt = () => onSig("SIGINT");
        const onTerm = () => onSig("SIGTERM");

        const softTimer = setTimeout(() => {
                console.warn("[Monitor Runner] Soft deadline reached; no new monitor claims will be started");
        }, RUN_SOFT_DEADLINE_MS);

        const hardTimer = setTimeout(() => {
                hardDeadlineTriggered = true;
                console.error("[Monitor Runner] Hard deadline exceeded; terminating process");
                process.exit(1);
        }, RUN_HARD_DEADLINE_MS);

        softTimer.unref();
        hardTimer.unref();
        process.once("SIGINT", onInt);
        process.once("SIGTERM", onTerm);

        try {
                const now = new Date();
                const due = await prisma.monitor.findMany({
                        where: { enabled: true, OR: [{ nextCheckAt: null }, { nextCheckAt: { lte: now } }] },
                        select: { id: true },
                        take: BATCH_SIZE,
                        orderBy: [{ nextCheckAt: "asc" }, { id: "asc" }],
                });

                const ids = due.map((monitor) => monitor.id);
                console.log(`[Monitor Runner] Found ${ids.length} due monitors`);
                const result = await processBatch(ids, {
                        softDeadlineAt,
                        hardDeadlineAt,
                        hardDeadlineManagedExternally: true,
                        shouldStop: () => sig !== null,
                        onHardDeadline: () => { hardDeadlineTriggered = true; process.exit(1); },
                });

                if (result.stoppedEarly) {
                        console.log(`[Monitor Runner] Stopped early after ${result.attempted}/${ids.length}`);
                        return;
                }
                console.log("[Monitor Runner] Scheduled monitor run completed");
        } finally {
                clearTimeout(softTimer);
                clearTimeout(hardTimer);
                process.off("SIGINT", onInt);
                process.off("SIGTERM", onTerm);
                if (!hardDeadlineTriggered) {
                        await closeRedisClient();
                        await prisma.$disconnect();
                }
        }
}

if (require.main === module) {
        main().catch((error) => {
                console.error("[Monitor Runner] Fatal error:", error);
                process.exitCode = 1;
        });
}
