import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
        config: { MONITOR_SCHEDULER_MODE: "github-actions" },
        schedule: vi.fn(),
        unschedule: vi.fn(),
        close: vi.fn(),
}));

vi.mock("../../src/config/env", () => ({
        env: mocks.config,
}));

vi.mock("../../src/queues/monitor.queue", () => ({
        monitorQueue: { close: mocks.close },
        scheduleMonitorCheck: mocks.schedule,
        unscheduleMonitorCheck: mocks.unschedule,
}));

import {
        closeMonitorScheduler,
        scheduleMonitorCheck,
        unscheduleMonitorCheck,
} from "../../src/queues/monitor-scheduler";

describe("monitor scheduler adapter", () => {
        beforeEach(() => {
                mocks.config.MONITOR_SCHEDULER_MODE = "github-actions";
                vi.clearAllMocks();
        });

        it("does not schedule in github-actions mode", async () => {
                await scheduleMonitorCheck("monitor-123", 60);
                expect(mocks.schedule).not.toHaveBeenCalled();
        });

        it("does not unschedule in github-actions mode", async () => {
                await unscheduleMonitorCheck("monitor-123");
                expect(mocks.unschedule).not.toHaveBeenCalled();
        });

        it("delegates scheduling in bullmq mode", async () => {
                mocks.config.MONITOR_SCHEDULER_MODE = "bullmq";
                await scheduleMonitorCheck("monitor-123", 60);
                expect(mocks.schedule).toHaveBeenCalledWith("monitor-123", 60);
        });

        it("delegates unscheduling in bullmq mode", async () => {
                mocks.config.MONITOR_SCHEDULER_MODE = "bullmq";
                await unscheduleMonitorCheck("monitor-123");
                expect(mocks.unschedule).toHaveBeenCalledWith("monitor-123");
        });

        it("closes the BullMQ queue after initialization", async () => {
                mocks.config.MONITOR_SCHEDULER_MODE = "bullmq";
                await scheduleMonitorCheck("monitor-123", 60);
                await closeMonitorScheduler();
                expect(mocks.close).toHaveBeenCalledOnce();
        });

        it("does nothing when closing an uninitialized scheduler", async () => {
                await closeMonitorScheduler();
                expect(mocks.close).not.toHaveBeenCalled();
        });
});