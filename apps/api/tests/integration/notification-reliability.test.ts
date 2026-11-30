import crypto from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

const { sendEmailMock } = vi.hoisted(() => ({
	sendEmailMock: vi.fn(),
}));

vi.mock("../../src/services/email.service", () => ({
	sendEmail: sendEmailMock,
}));

import { prisma } from "../../src/config/database";
import { handleNotificationFailure } from "../../src/workers/notification-failure.handler";
import { processNotification } from "../../src/workers/notification.processor";
import {
	enqueuePendingNotifications,
	recoverStaleSendingNotifications,
} from "../../src/workers/notification-recovery";

const createdUserIds: string[] = [];

async function createNotificationFixture(options?: {
	status?: "PENDING" | "SENDING" | "SENT" | "FAILED" | "DELIVERY_UNKNOWN";
	attemptStartedAt?: Date | null;
}) {
	const unique = crypto.randomUUID();
	const user = await prisma.user.create({
		data: {
			name: "Notification Test User",
			email: `notif-${unique}@example.com`,
			passwordHash: "not-used-in-test",
		},
	});
	createdUserIds.push(user.id);

	const monitor = await prisma.monitor.create({
		data: {
			userId: user.id,
			name: `Monitor ${unique.slice(0, 8)}`,
			url: "https://example.com",
		},
	});

	const incident = await prisma.incident.create({
		data: {
			monitorId: monitor.id,
			status: "OPEN",
			failureCount: 2,
			startedAt: new Date(),
		},
	});

	const notification = await prisma.notification.create({
		data: {
			incidentId: incident.id,
			channel: "EMAIL",
			eventType: "INCIDENT_OPENED",
			recipient: user.email,
			status: options?.status ?? "PENDING",
			attemptStartedAt: options?.attemptStartedAt ?? null,
		},
	});

	return { user, monitor, incident, notification };
}

describe("Notification reliability - PostgreSQL integration tests", () => {
	afterEach(async () => {
		vi.clearAllMocks();

		if (createdUserIds.length > 0) {
			await prisma.user.deleteMany({
				where: { id: { in: createdUserIds.splice(0) } },
			});
		}
	});

	afterAll(async () => {
		// Keep shared Prisma client open for other integration tests.
	});

	it("allows only one concurrent worker to claim and send a PENDING notification", async () => {
		const { notification } = await createNotificationFixture();

		let signalEmailStarted!: () => void;
		const emailStarted = new Promise<void>((resolve) => {
			signalEmailStarted = resolve;
		});

		let finishEmail!: (value: {
			messageId: string;
			accepted: string[];
			rejected: string[];
		}) => void;
		const emailGate = new Promise<{
			messageId: string;
			accepted: string[];
			rejected: string[];
		}>((resolve) => {
			finishEmail = resolve;
		});

		sendEmailMock.mockImplementationOnce(() => {
			signalEmailStarted();
			return emailGate;
		});

		const firstRun = processNotification({ notificationId: notification.id });
		await emailStarted;

		// Second worker attempts to process the same notification concurrently.
		await processNotification({ notificationId: notification.id });
		expect(sendEmailMock).toHaveBeenCalledTimes(1);

		finishEmail({
			messageId: "msg-concurrent-1",
			accepted: [notification.recipient],
			rejected: [],
		});
		await firstRun;

		const updated = await prisma.notification.findUnique({
			where: { id: notification.id },
		});
		expect(updated?.status).toBe("SENT");
		expect(updated?.providerMessageId).toBe("msg-concurrent-1");
		expect(sendEmailMock).toHaveBeenCalledTimes(1);
	});

	it("handles retryable pre-delivery failure, permanent failure, ambiguous delivery, and concurrent state changes", async () => {
		// 1. Retryable pre-delivery failure returns notification to PENDING
		const retryCase = await createNotificationFixture();
		sendEmailMock.mockRejectedValueOnce(
			Object.assign(new Error("Connection reset"), {
				code: "ECONNRESET",
				command: "CONN",
			}),
		);

		try {
			await processNotification({
				notificationId: retryCase.notification.id,
			});
		} catch (error) {
			await expect(
				handleNotificationFailure(
					retryCase.notification.id,
					error,
					1,
					5,
				),
			).rejects.toThrow("Connection reset");
		}

		const afterRetryable = await prisma.notification.findUnique({
			where: { id: retryCase.notification.id },
		});
		expect(afterRetryable?.status).toBe("PENDING");
		expect(afterRetryable?.errorMessage).toContain("Connection reset");

		// 2. Permanent delivery failure transitions immediately to FAILED
		const permCase = await createNotificationFixture();
		sendEmailMock.mockResolvedValueOnce({
			messageId: "msg-rejected",
			accepted: [],
			rejected: [permCase.notification.recipient],
		});

		try {
			await processNotification({
				notificationId: permCase.notification.id,
			});
		} catch (error) {
			await handleNotificationFailure(
				permCase.notification.id,
				error,
				1,
				5,
			);
		}

		const afterPerm = await prisma.notification.findUnique({
			where: { id: permCase.notification.id },
		});
		expect(afterPerm?.status).toBe("FAILED");

		// 3. Ambiguous DATA-stage failure transitions to DELIVERY_UNKNOWN and is never auto-resent
		const ambiguousCase = await createNotificationFixture();
		sendEmailMock.mockRejectedValueOnce(
			Object.assign(new Error("Socket closed after DATA"), {
				code: "ECONNRESET",
				command: "DATA",
			}),
		);

		try {
			await processNotification({
				notificationId: ambiguousCase.notification.id,
			});
		} catch (error) {
			await handleNotificationFailure(
				ambiguousCase.notification.id,
				error,
				1,
				5,
			);
		}

		const afterAmbiguous = await prisma.notification.findUnique({
			where: { id: ambiguousCase.notification.id },
		});
		expect(afterAmbiguous?.status).toBe("DELIVERY_UNKNOWN");

		// Calling processNotification again on DELIVERY_UNKNOWN must not resend.
		sendEmailMock.mockClear();
		await processNotification({
			notificationId: ambiguousCase.notification.id,
		});
		expect(sendEmailMock).not.toHaveBeenCalled();

		// 4. Concurrent state change: handleNotificationFailure does not overwrite DELIVERY_UNKNOWN
		await handleNotificationFailure(
			ambiguousCase.notification.id,
			new Error("Late error"),
			5,
			5,
		);
		const afterLateFailure = await prisma.notification.findUnique({
			where: { id: ambiguousCase.notification.id },
		});
		expect(afterLateFailure?.status).toBe("DELIVERY_UNKNOWN");
	});

	it("recovers stale SENDING notifications and re-enqueues PENDING notifications in batches", async () => {
		const staleDate = new Date(Date.now() - 5 * 60 * 1000);
		const freshDate = new Date();

		const staleSending = await createNotificationFixture({
			status: "SENDING",
			attemptStartedAt: staleDate,
		});
		const freshSending = await createNotificationFixture({
			status: "SENDING",
			attemptStartedAt: freshDate,
		});
		const terminalSent = await createNotificationFixture({ status: "SENT" });
		const terminalFailed = await createNotificationFixture({
			status: "FAILED",
		});
		const terminalUnknown = await createNotificationFixture({
			status: "DELIVERY_UNKNOWN",
		});
		const pending1 = await createNotificationFixture({ status: "PENDING" });
		const pending2 = await createNotificationFixture({ status: "PENDING" });
		const pending3 = await createNotificationFixture({ status: "PENDING" });

		await recoverStaleSendingNotifications();

		expect(
			(
				await prisma.notification.findUnique({
					where: { id: staleSending.notification.id },
				})
			)?.status,
		).toBe("DELIVERY_UNKNOWN");

		expect(
			(
				await prisma.notification.findUnique({
					where: { id: freshSending.notification.id },
				})
			)?.status,
		).toBe("SENDING");

		const enqueuedIds: string[] = [];
		await enqueuePendingNotifications(2, async (id) => {
			enqueuedIds.push(id);
		});

		expect(enqueuedIds).toContain(pending1.notification.id);
		expect(enqueuedIds).toContain(pending2.notification.id);
		expect(enqueuedIds).toContain(pending3.notification.id);
		expect(enqueuedIds).not.toContain(terminalSent.notification.id);
		expect(enqueuedIds).not.toContain(terminalFailed.notification.id);
		expect(enqueuedIds).not.toContain(terminalUnknown.notification.id);
		expect(enqueuedIds).not.toContain(staleSending.notification.id);
		expect(enqueuedIds).not.toContain(freshSending.notification.id);
	});
});
