import { closeMonitorScheduler } from "./queues/monitor-scheduler";
import { closeNotificationScheduler } from "./queues/notification-scheduler";
import { prisma } from "./config/database";
import app from "./app";
import { env } from "./config/env";
import { closeRedisClient } from "./config/redis";

const server = app.listen(env.PORT, "0.0.0.0", () => {
	console.log("--------------------------------");
	console.log("PulseWatch API started");
	console.log(`Environment: ${env.NODE_ENV}`);
	console.log(`Port: ${env.PORT}`);
	console.log(`Health: http://0.0.0.0:${env.PORT}/api/v1/health`);
	console.log("--------------------------------");
});
let isShuttingDown = false;

async function shutdown(signal: string) {
	if (isShuttingDown) {
		console.log("Shutdown already in progress. Ignoring signal.");
		return;
	}

	isShuttingDown = true;
	console.log(`${signal} received. Shutting down...`);

	server.close(async (error) => {
		if (error) {
			console.error("Server shutdown error:", error);
			process.exitCode = 1;
		}

		try {
			await closeMonitorScheduler();
			console.log("Monitor scheduler closed.");
		} catch (cleanupError) {
			console.error("Monitor scheduler shutdown error:", cleanupError);
			process.exitCode = 1;
		}

		try {
			await closeNotificationScheduler();
			console.log("Notification scheduler closed.");
		} catch (cleanupError) {
			console.error(
				"Notification scheduler shutdown error:",
				cleanupError,
			);
			process.exitCode = 1;
		}

		try {
			await closeRedisClient();
			console.log("Redis client disconnected.");
		} catch (cleanupError) {
			console.error("Redis shutdown error:", cleanupError);
			process.exitCode = 1;
		}

		try {
			await prisma.$disconnect();
			console.log("Database disconnected.");
		} catch (cleanupError) {
			console.error("Database shutdown error:", cleanupError);
			process.exitCode = 1;
		}

		console.log("Server shutdown completed.");
	});
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
