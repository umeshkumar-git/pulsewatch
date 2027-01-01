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

monitorLockRedisClient.on("connect", () => {
	logger.info({
		component: "redis",
		event: "redis.monitor_lock.connection.connect",
		message: "Redis monitor-lock client connecting",
		redisStatus: monitorLockRedisClient.status,
		redisReady: monitorLockRedisClient.status === "ready",
	});
});

monitorLockRedisClient.on("ready", () => {
	logger.info({
		component: "redis",
		event: "redis.monitor_lock.connection.ready",
		message: "Redis monitor-lock client ready",
		redisStatus: monitorLockRedisClient.status,
		redisReady: true,
	});
});

monitorLockRedisClient.on("reconnecting", (delayMs: number) => {
	logger.warn({
		component: "redis",
		event: "redis.monitor_lock.connection.reconnecting",
		message: "Redis monitor-lock client reconnecting",
		redisStatus: monitorLockRedisClient.status,
		redisReady: false,
		reconnectDelayMs: delayMs,
	});
});

monitorLockRedisClient.on("close", () => {
	logger.warn({
		component: "redis",
		event: "redis.monitor_lock.connection.close",
		message: "Redis monitor-lock connection closed",
		redisStatus: monitorLockRedisClient.status,
		redisReady: false,
	});
});

monitorLockRedisClient.on("end", () => {
	logger.warn({
		component: "redis",
		event: "redis.monitor_lock.connection.end",
		message: "Redis monitor-lock connection ended",
		redisStatus: monitorLockRedisClient.status,
		redisReady: false,
	});
});

monitorLockRedisClient.on("error", (error: Error) => {
	logger.error({
		component: "redis",
		event: "redis.monitor_lock.connection.error",
		message: "Redis monitor-lock connection error",
		redisStatus: monitorLockRedisClient.status,
		redisReady: monitorLockRedisClient.status === "ready",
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
