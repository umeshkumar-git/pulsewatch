import Redis from "ioredis";
import type { ConnectionOptions } from "bullmq";

import { env } from "./env";

const redisUrl = new URL(env.REDIS_URL);

export const redisConnection: ConnectionOptions = {
	host: redisUrl.hostname,
	port: Number(redisUrl.port || 6379),

	username: redisUrl.username
		? decodeURIComponent(redisUrl.username)
		: undefined,

	password: redisUrl.password
		? decodeURIComponent(redisUrl.password)
		: undefined,

	db: redisUrl.pathname.length > 1 ? Number(redisUrl.pathname.slice(1)) : 0,

	maxRetriesPerRequest: null,

	...(redisUrl.protocol === "rediss:" ? { tls: {} } : {}),
};
export const redisClient = new Redis(redisConnection);
redisClient.on("error", (error: Error) => {
	console.error("[Redis] Connection error:", error.message);
});
export const monitorLockRedisClient = new Redis(env.REDIS_URL, {
	commandTimeout: 3_000,
	connectTimeout: 3_000,
	maxRetriesPerRequest: 1,
	enableOfflineQueue: false,
	retryStrategy: (times) =>
		times <= 2 ? Math.min(times * 100, 500) : null,
});

monitorLockRedisClient.on("error", (error: Error) => {
	console.error("[Redis Monitor Lock] Connection error:", error.message);
});

export async function closeRedisClient(): Promise<void> {
	if (redisClient.status !== "end") {
		redisClient.disconnect();
	}

	if (monitorLockRedisClient.status !== "end") {
		monitorLockRedisClient.disconnect();
	}

	console.log("[Redis] Clients disconnected.");
}
