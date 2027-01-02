import { randomUUID } from "node:crypto";
import { monitorLockRedisClient } from "../config/redis";
import { logger } from "../utils/logger";

const LOCK_TTL_MS = 30_000;
const LOCK_RENEW_INTERVAL_MS = 10_000;

const RELEASE_LOCK_SCRIPT = `
  if redis.call("GET", KEYS[1]) == ARGV[1] then
    return redis.call("DEL", KEYS[1])
  end
  return 0
`;

const RENEW_LOCK_SCRIPT = `
  if redis.call("GET", KEYS[1]) == ARGV[1] then
    return redis.call("PEXPIRE", KEYS[1], ARGV[2])
  end
  return 0
`;

export async function acquireMonitorLock(monitorId: string) {
	const lockKey = `pulsewatch:monitor-lock:${monitorId}`;
	const lockToken = randomUUID();

	logger.info({
		component: "monitor-lock",
		event: "monitor.lock.acquire.started",
		message: "Attempting to acquire monitor lock",
		monitorId,
		redisStatus: monitorLockRedisClient.status,
		redisReady: monitorLockRedisClient.status === "ready",
	});

	let acquired: "OK" | null;
	try {
		acquired = await monitorLockRedisClient.set(
			lockKey,
			lockToken,
			"PX",
			LOCK_TTL_MS,
			"NX",
		);
	} catch (error) {
		logger.error({
			component: "monitor-lock",
			event: "monitor.lock.acquire_failed",
			message: "Failed to acquire monitor lock",
			stage: "redis_set",
			monitorId,
			redisStatus: monitorLockRedisClient.status,
			redisReady: monitorLockRedisClient.status === "ready",
			error,
		});
		throw error;
	}

	if (acquired !== "OK") {
		return null;
	}

	let released = false;
	let lost = false;
	let renewalTimer: ReturnType<typeof setTimeout>;

	const scheduleRenewal = () => {
		if (released || lost) return;

		renewalTimer = setTimeout(async () => {
			if (released || lost) return;

			try {
				const renewed = await monitorLockRedisClient.eval(
					RENEW_LOCK_SCRIPT,
					1,
					lockKey,
					lockToken,
					String(LOCK_TTL_MS),
				);

				if (released) return;

				if (renewed !== 1) {
					lost = true;
					return;
				}
			} catch {
				if (!released) {
					lost = true;
				}
				return;
			}

			scheduleRenewal();
		}, LOCK_RENEW_INTERVAL_MS);

		renewalTimer.unref();
	};

	scheduleRenewal();

	return {
		isLost: () => lost,

		assertOwned: async () => {
			if (lost || released) {
				return false;
			}

			try {
				const currentToken = await monitorLockRedisClient.get(lockKey);

				if (currentToken !== lockToken) {
					lost = true;
					return false;
				}

				return true;
			} catch {
				lost = true;
				return false;
			}
		},

		release: async () => {
			if (released) return;

			released = true;
			clearTimeout(renewalTimer);

			await monitorLockRedisClient.eval(
				RELEASE_LOCK_SCRIPT,
				1,
				lockKey,
				lockToken,
			);
		},
	};
}
