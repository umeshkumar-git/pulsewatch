import Redis from "ioredis";
import type { ConnectionOptions } from "bullmq";
import { logger } from "../utils/logger";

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
	logger.error({
		component: "redis",
		event: "redis.connection.error",
		message: "Redis connection error",
		error,
	});
});

export const monitorLockRedisClient = new Redis(env.REDIS_URL, {
	commandTimeout: 3_000,
	connectTimeout: 3_000,
	maxRetriesPerRequest: 1,
	enableOfflineQueue: false,
	retryStrategy: (times) => (times <= 2 ? Math.min(times * 100, 500) : null),
});

monitorLockRedisClient.on("error", (error: Error) => {
	logger.error({
		component: "redis",
		event: "redis.monitor_lock.connection.error",
		message: "Redis monitor-lock connection error",
		error,
	});
});

export async function closeRedisClient(): Promise<void> {
	if (redisClient.status !== "end") {
		redisClient.disconnect();
	}

	if (monitorLockRedisClient.status !== "end") {
		monitorLockRedisClient.disconnect();
	}

	logger.info({
		component: "redis",
		event: "redis.client.disconnected",
		message: "Redis clients disconnected",
	});
}
