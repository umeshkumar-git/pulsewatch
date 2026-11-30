import crypto from "node:crypto";
import { Queue, Worker } from "bullmq";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

const { sendEmailMock } = vi.hoisted(() => ({
	sendEmailMock: vi.fn(),
}));

vi.mock("../../src/services/email.service", () => ({
	sendEmail: sendEmailMock,
}));

import { prisma } from "../../src/config/database";
import { redisConnection } from "../../src/config/redis";
import type { NotificationJobData } from "../../src/queues/notification.queue";
import { handleNotificationFailure } from "../../src/workers/notification-failure.handler";
import { processNotification } from "../../src/workers/notification.processor";

const createdUserIds: string[] = [];
const queuesToClean: Array<{ queue: Queue; worker: Worker }> = [];

async function createNotificationFixture() {
	const unique = crypto.randomUUID();
	const user = await prisma.user.create({
		data: {
			name: "Queue Test User",
			email: `queue-notif-${unique}@example.com`,
			passwordHash: "not-used",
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
			status: "PENDING",
		},
	});

	return notification;
}

function createTestQueueAndWorker() {
	const queueName = `email-notifications-test-${crypto.randomUUID()}`;

	const queue = new Queue<NotificationJobData>(queueName, {
		connection: redisConnection,
		defaultJobOptions: {
			attempts: 3,
			backoff: { type: "fixed", delay: 50 },
			removeOnComplete: true,
			removeOnFail: true,
		},
	});

	const worker = new Worker<NotificationJobData>(
		queueName,
		async (job) => {
			try {
				await processNotification(job.data);
			} catch (error) {
				await handleNotificationFailure(
					job.data.notificationId,
					error,
					job.attemptsMade,
					job.opts.attempts ?? 1,
				);
			}
		},
		{
			connection: redisConnection,
			concurrency: 1,
		},
	);

	queuesToClean.push({ queue, worker });
	return { queue, worker };
}

describe("Notification BullMQ retry & deduplication - real Redis integration", () => {
	afterEach(async () => {
		vi.clearAllMocks();

		for (const { worker, queue } of queuesToClean.splice(0)) {
			await worker.close();
			await queue.obliterate({ force: true });
			await queue.close();
		}

		if (createdUserIds.length > 0) {
			await prisma.user.deleteMany({
				where: { id: { in: createdUserIds.splice(0) } },
			});
		}
	});

	afterAll(async () => {
		// Keep shared Prisma client open for other tests.
	});

	it("retries retryable errors up to configured attempts and transitions to FAILED when exhausted", async () => {
		const notification = await createNotificationFixture();
		const { queue, worker } = createTestQueueAndWorker();
		await worker.waitUntilReady();

		sendEmailMock.mockRejectedValue(
			Object.assign(new Error("Temporary SMTP timeout"), {
				code: "ETIMEDOUT",
				command: "CONN",
			}),
		);

		let resolveExhausted!: () => void;
		const exhausted = new Promise<void>((resolve) => {
			resolveExhausted = resolve;
		});

		worker.on("completed", () => {
			resolveExhausted();
		});

		await queue.add(
			"send-email",
			{ notificationId: notification.id },
			{ jobId: `notification-${notification.id}` },
		);

		await exhausted;

		expect(sendEmailMock).toHaveBeenCalledTimes(3);

		const stored = await prisma.notification.findUnique({
			where: { id: notification.id },
		});
		expect(stored?.status).toBe("FAILED");
		expect(stored?.errorMessage).toContain("Temporary SMTP timeout");
	});

	it("does not retry permanent failures or DELIVERY_UNKNOWN outcomes", async () => {
		const permNotification = await createNotificationFixture();
		const unknownNotification = await createNotificationFixture();
		const { queue, worker } = createTestQueueAndWorker();
		await worker.waitUntilReady();

		sendEmailMock
			.mockResolvedValueOnce({
				messageId: "msg-perm",
				accepted: [],
				rejected: [permNotification.recipient],
			})
			.mockRejectedValueOnce(
				Object.assign(new Error("Connection dropped after DATA"), {
					code: "ECONNRESET",
					command: "DATA",
				}),
			);

		let completedCount = 0;
		let resolveDone!: () => void;
		const bothDone = new Promise<void>((resolve) => {
			resolveDone = resolve;
		});

		worker.on("completed", () => {
			completedCount += 1;
			if (completedCount === 2) {
				resolveDone();
			}
		});

		await queue.add(
			"send-email",
			{ notificationId: permNotification.id },
			{ jobId: `notification-${permNotification.id}` },
		);
		await queue.add(
			"send-email",
			{ notificationId: unknownNotification.id },
			{ jobId: `notification-${unknownNotification.id}` },
		);

		await bothDone;

		expect(sendEmailMock).toHaveBeenCalledTimes(2);
		expect(
			(
				await prisma.notification.findUnique({
					where: { id: permNotification.id },
				})
			)?.status,
		).toBe("FAILED");
		expect(
			(
				await prisma.notification.findUnique({
					where: { id: unknownNotification.id },
				})
			)?.status,
		).toBe("DELIVERY_UNKNOWN");
	});

	it("deduplicates jobs with the same jobId and prevents duplicate provider calls", async () => {
		const notification = await createNotificationFixture();
		const { queue, worker } = createTestQueueAndWorker();
		await worker.waitUntilReady();

		sendEmailMock.mockResolvedValue({
			messageId: "msg-dedup-1",
			accepted: [notification.recipient],
			rejected: [],
		});

		let resolveCompleted!: () => void;
		const done = new Promise<void>((resolve) => {
			resolveCompleted = resolve;
		});

		worker.on("completed", () => {
			resolveCompleted();
		});

		const jobId = `notification-${notification.id}`;
		await queue.add(
			"send-email",
			{ notificationId: notification.id },
			{ jobId, removeOnComplete: false },
		);
		await queue.add(
			"send-email",
			{ notificationId: notification.id },
			{ jobId, removeOnComplete: false },
		);

		await done;

		expect(sendEmailMock).toHaveBeenCalledTimes(1);
		const stored = await prisma.notification.findUnique({
			where: { id: notification.id },
		});
		expect(stored?.status).toBe("SENT");
	});
});
