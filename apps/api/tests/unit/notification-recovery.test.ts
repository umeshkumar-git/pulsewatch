
import { beforeEach, describe, expect, it, vi } from "vitest";

const { findManyMock, updateManyMock } = vi.hoisted(() => ({
        findManyMock: vi.fn(),
        updateManyMock: vi.fn(),
}));

vi.mock("../../src/config/database", () => ({
        prisma: {
                notification: {
                        findMany: findManyMock,
                        updateMany: updateManyMock,
                },
        },
}));

import {
        enqueuePendingNotifications,
        recoverStaleSendingNotifications,
} from "../../src/workers/notification-recovery";

describe("recoverStaleSendingNotifications", () => {
        beforeEach(() => {
                updateManyMock.mockReset();
                updateManyMock.mockResolvedValue({ count: 2 });
        });

        it("marks stale SENDING notifications as DELIVERY_UNKNOWN", async () => {
                const now = new Date("2026-12-03T12:00:00.000Z");

                await expect(
                        recoverStaleSendingNotifications(now),
                ).resolves.toBe(2);

                expect(updateManyMock).toHaveBeenCalledWith({
                        where: {
                                status: "SENDING",
                                attemptStartedAt: {
                                        lt: new Date(
                                                "2026-12-03T11:58:00.000Z",
                                        ),
                                },
                        },
                        data: {
                                status: "DELIVERY_UNKNOWN",
                                errorMessage:
                                        "Worker stopped or timed out during SMTP delivery. Manual reconciliation required.",
                        },
                });
        });

        it("returns zero when no stale notifications exist", async () => {
                updateManyMock.mockResolvedValue({ count: 0 });

                await expect(
                        recoverStaleSendingNotifications(),
                ).resolves.toBe(0);
        });
});

describe("enqueuePendingNotifications", () => {
        beforeEach(() => {
                findManyMock.mockReset();
        });

        it("enqueues pending notifications in batches", async () => {
                findManyMock
                        .mockResolvedValueOnce([
                                { id: "notification-1" },
                                { id: "notification-2" },
                        ])
                        .mockResolvedValueOnce([
                                { id: "notification-3" },
                        ]);

                const enqueueFn = vi.fn().mockResolvedValue(undefined);

                await expect(
                        enqueuePendingNotifications(2, enqueueFn),
                ).resolves.toBe(3);

                expect(enqueueFn).toHaveBeenCalledTimes(3);
                expect(enqueueFn).toHaveBeenNthCalledWith(
                        1,
                        "notification-1",
                );
                expect(enqueueFn).toHaveBeenNthCalledWith(
                        2,
                        "notification-2",
                );
                expect(enqueueFn).toHaveBeenNthCalledWith(
                        3,
                        "notification-3",
                );

                expect(findManyMock).toHaveBeenCalledTimes(2);
                expect(findManyMock).toHaveBeenNthCalledWith(
                        2,
                        expect.objectContaining({
                                cursor: { id: "notification-2" },
                                skip: 1,
                        }),
                );
        });

        it("returns zero when there are no pending notifications", async () => {
                findManyMock.mockResolvedValueOnce([]);

                const enqueueFn = vi.fn();

                await expect(
                        enqueuePendingNotifications(500, enqueueFn),
                ).resolves.toBe(0);

                expect(enqueueFn).not.toHaveBeenCalled();
        });
        it("continues enqueueing when an individual notification fails", async () => {
                findManyMock.mockResolvedValueOnce([{ id: "notification-1" }, { id: "notification-2" }, { id: "notification-3" }]).mockResolvedValueOnce([]);
                const enqueueFn = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Redis unavailable")).mockResolvedValueOnce(undefined);
                await expect(enqueuePendingNotifications(3, enqueueFn)).resolves.toBe(2);
                expect(enqueueFn).toHaveBeenCalledTimes(3);
        });
});
