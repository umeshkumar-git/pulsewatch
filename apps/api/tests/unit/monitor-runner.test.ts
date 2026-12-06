import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
        check: vi.fn(),
        findMany: vi.fn(),
        disconnect: vi.fn(),
        closeRedis: vi.fn(),
}));

vi.mock("../../src/workers/monitor.processor", () => ({
        processMonitorCheck: mocks.check,
}));

vi.mock("../../src/config/database", () => ({
        prisma: {
                monitor: { findMany: mocks.findMany },
                $disconnect: mocks.disconnect,
        },
}));

vi.mock("../../src/config/redis", () => ({
        closeRedisClient: mocks.closeRedis,
}));

import {
        main,
        processBatch,
        RUN_HARD_DEADLINE_MS,
} from "../../src/workers/monitor-runner";

describe("processBatch", () => {
        beforeEach(() => {
                vi.useFakeTimers();
                vi.clearAllMocks();
        });

        afterEach(() => {
                vi.useRealTimers();
                vi.restoreAllMocks();
        });

        it("processes all monitors within deadlines", async () => {
                mocks.check.mockResolvedValue(undefined);

                const result = await processBatch(["m1", "m2", "m3"], {
                        concurrency: 2,
                });

                expect(result).toEqual({
                        attempted: 3,
                        stoppedEarly: false,
                        timedOut: false,
                });
        });

        it("stops claiming new monitors after soft deadline and drains active work", async () => {
                mocks.check.mockImplementation(() => new Promise((r) => setTimeout(r, 100)));
                const run = processBatch(["m1", "m2", "m3"], { concurrency: 1, softDeadlineMs: 150, hardDeadlineMs: 500 });
                await vi.advanceTimersByTimeAsync(200);
                expect(await run).toEqual({ attempted: 2, stoppedEarly: true, timedOut: false });
        });

        it("stops claiming when shouldStop flips true", async () => {
                let stop = false;
                mocks.check.mockImplementation(async () => { stop = true; });
                const result = await processBatch(["m1", "m2", "m3"], { concurrency: 1, shouldStop: () => stop });
                expect(result).toEqual({ attempted: 1, stoppedEarly: true, timedOut: false });
        });

        it("does not claim monitors when the overall soft deadline has already passed", async () => {
                mocks.check.mockResolvedValue(undefined);
                const result = await processBatch(["m1", "m2"], { concurrency: 1, softDeadlineAt: Date.now() - 1, hardDeadlineAt: Date.now() + 10_000 });
                expect(mocks.check).not.toHaveBeenCalled();
                expect(result).toEqual({ attempted: 0, stoppedEarly: true, timedOut: false });
        });

        it("invokes onHardDeadline without returning before active work finishes", async () => {
                let finishCheck!: () => void;
                mocks.check.mockImplementation(() => new Promise<void>((r) => { finishCheck = r; }));
                const onHardDeadline = vi.fn();
                let settled = false;
                const run = processBatch(["m1", "m2"], { concurrency: 1, softDeadlineMs: 50, hardDeadlineMs: 100, onHardDeadline }).then((res) => { settled = true; return res; });
                await vi.advanceTimersByTimeAsync(100);
                expect(onHardDeadline).toHaveBeenCalledTimes(1);
                expect(settled).toBe(false);
                finishCheck();
                expect(await run).toEqual({ attempted: 1, stoppedEarly: true, timedOut: true });
        });
});

describe("main", () => {
        beforeEach(() => {
                vi.useFakeTimers();
                vi.clearAllMocks();
        });

        afterEach(() => {
                vi.useRealTimers();
                vi.restoreAllMocks();
        });

        it("terminates when the initial due-monitor query exceeds the hard deadline", async () => {
                let resolveFindMany!: (value: { id: string }[]) => void;

                mocks.findMany.mockImplementation(
                        () =>
                                new Promise<{ id: string }[]>((resolve) => {
                                        resolveFindMany = resolve;
                                }),
                );

                const exitSpy = vi
                        .spyOn(process, "exit")
                        .mockImplementation((() => undefined) as never);

                const run = main();

                await vi.advanceTimersByTimeAsync(RUN_HARD_DEADLINE_MS);

                expect(exitSpy).toHaveBeenCalledWith(1);
                expect(mocks.check).not.toHaveBeenCalled();

                resolveFindMany([]);
                await run;

                expect(mocks.disconnect).not.toHaveBeenCalled();
                expect(mocks.closeRedis).not.toHaveBeenCalled();
        });
});
