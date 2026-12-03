import { prisma } from "../config/database";
import { closeEmailTransport } from "../services/email.service";
import { processNotification } from "./notification.processor";
import { handleNotificationFailure } from "./notification-failure.handler";
import { recoverStaleSendingNotifications } from "./notification-recovery";

const BATCH_SIZE = 500;
const CONCURRENCY = 5;

async function processBatch(notificationIds: string[]): Promise<void> {
	let nextIndex = 0;

	async function worker(): Promise<void> {
		while (nextIndex < notificationIds.length) {
			const index = nextIndex++;
			const notificationId = notificationIds[index];

			try {
				await processNotification({ notificationId });
			} catch (error) {
				try {
					await handleNotificationFailure(notificationId, error);
				} catch (handlingError) {
					// Retryable failures are rethrown by the
					// existing handler after resetting PENDING.
					console.error(
						`[Email Runner] Notification ${notificationId} processing failed:`,
						handlingError,
					);
				}
			}
		}
	}

	await Promise.all(
		Array.from(
			{
				length: Math.min(CONCURRENCY, notificationIds.length),
			},
			() => worker(),
		),
	);
}

async function main(): Promise<void> {
	console.log("[Email Runner] Starting scheduled notification run");

	try {
		const requiredSmtpSettings = [
			"SMTP_HOST",
			"SMTP_USER",
			"SMTP_PASS",
			"NOTIFICATION_FROM",
		];

		const missingSmtpSettings = requiredSmtpSettings.filter(
			(key) => !process.env[key]?.trim(),
		);

		if (missingSmtpSettings.length > 0) {
			console.log(
				`[Email Runner] Skipping run: missing SMTP settings (${missingSmtpSettings.join(", ")})`,
			);
			return;
		}

		await recoverStaleSendingNotifications();

		// Take one bounded snapshot. Do not repeatedly query PENDING
		// because retryable failures may return to PENDING in this run.
		const pendingNotifications = await prisma.notification.findMany({
			where: {
				status: "PENDING",
			},
			select: {
				id: true,
			},
			take: BATCH_SIZE,
			orderBy: [{ createdAt: "asc" }, { id: "asc" }],
		});

		const notificationIds = pendingNotifications.map(
			(notification) => notification.id,
		);

		console.log(
			`[Email Runner] Found ${notificationIds.length} pending notifications`,
		);

		await processBatch(notificationIds);

		console.log("[Email Runner] Scheduled notification run completed");
	} finally {
		closeEmailTransport();
		await prisma.$disconnect();
	}
}

main().catch((error) => {
	console.error("[Email Runner] Fatal error:", error);
	process.exitCode = 1;
});
