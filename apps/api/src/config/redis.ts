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
export async function closeRedisClient(): Promise<void> {
	if (redisClient.status === "end") {
		return;
	}

	// Stop automatic reconnection before closing the client.
	redisClient.disconnect();

	logger.info({
		component: "redis",
		event: "redis.client.disconnected",
		message: "Redis client disconnected",
	});
}
