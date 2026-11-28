import type { NextFunction, Request, Response, RequestHandler } from "express";
import rateLimit, {
	ipKeyGenerator,
	type Store,
} from "express-rate-limit";
import { RedisStore, type RedisReply } from "rate-limit-redis";

import { redisClient } from "../config/redis";

export interface RateLimitPolicyConfig {
	readonly limit: number;
	readonly windowMs: number;
	readonly prefix: string;
	readonly keyStrategy: "ip" | "user";
	readonly message: string;
}

export const RATE_LIMIT_POLICIES = {
	auth: {
		limit: 10,
		windowMs: 15 * 60 * 1000,
		prefix: "rl:auth:",
		keyStrategy: "ip",
		message: "Too many authentication requests. Try again later.",
	},
	monitorWrite: {
		limit: 30,
		windowMs: 60 * 1000,
		prefix: "rl:monitors:write:",
		keyStrategy: "user",
		message: "Too many monitor write requests. Please slow down.",
	},
	statusPageWrite: {
		limit: 20,
		windowMs: 60 * 1000,
		prefix: "rl:status-pages:write:",
		keyStrategy: "user",
		message: "Too many status page write requests. Please slow down.",
	},
	incidentWrite: {
		limit: 30,
		windowMs: 60 * 1000,
		prefix: "rl:incidents:write:",
		keyStrategy: "user",
		message: "Too many incident write requests. Please slow down.",
	},
	publicStatus: {
		limit: 60,
		windowMs: 60 * 1000,
		prefix: "rl:status-pages:public:",
		keyStrategy: "ip",
		message: "Too many status page requests. Please try again shortly.",
	},
} as const satisfies Record<string, RateLimitPolicyConfig>;

/**
 * Generates an IPv4/IPv6-safe rate-limit key using express-rate-limit's
 * ipKeyGenerator helper.
 */
export function getIpRateLimitKey(req: Request): string {
	return ipKeyGenerator(req.ip ?? req.socket?.remoteAddress ?? "unknown");
}

/**
 * Generates a rate-limit key scoped to the authenticated user (req.user.id),
 * falling back to an IP-based key only when req.user is unavailable.
 */
export function getUserRateLimitKey(req: Request): string {
	if (req.user?.id) {
		return `user:${req.user.id}`;
	}

	return `ip:${getIpRateLimitKey(req)}`;
}

/**
 * Creates a RedisStore backed by the shared ioredis client with a dedicated
 * key prefix so counters cannot collide across limiters.
 */
export function createRedisRateLimitStore(prefix: string): RedisStore {
	return new RedisStore({
		prefix,
		sendCommand: (command: string, ...args: string[]) =>
			redisClient.call(command, ...args) as Promise<RedisReply>,
	});
}

export interface CreateRateLimiterOptions extends RateLimitPolicyConfig {
	/**
	 * Optional custom store (primarily for isolated unit testing).
	 * In non-test environments, RedisStore is always used.
	 */
	store?: Store;
	/**
	 * When true (the default), skips rate limiting and avoids eager RedisStore
	 * initialization in NODE_ENV=test so integration tests do not require a
	 * live Redis server. Never disables rate limiting in production/development.
	 */
	skipInTest?: boolean;
	/**
	 * Controls fail-open vs fail-closed behavior if Redis errors occur.
	 * Defaults to true (fail-open with error logging) so transient Redis
	 * outages do not block all API traffic.
	 */
	passOnStoreError?: boolean;
}

/**
 * Builds an express-rate-limit middleware configured with draft-8 standard
 * headers, Retry-After support, no legacy headers, and a Redis-backed store.
 */
export function createRateLimiter(
	options: CreateRateLimiterOptions,
): RequestHandler {
	const {
		limit,
		windowMs,
		prefix,
		keyStrategy,
		message,
		store,
		skipInTest = true,
		passOnStoreError = true,
	} = options;

	if (skipInTest && process.env.NODE_ENV === "test") {
		return (_req: Request, _res: Response, next: NextFunction) => {
			next();
		};
	}

	const keyGenerator =
		keyStrategy === "user" ? getUserRateLimitKey : getIpRateLimitKey;

	return rateLimit({
		windowMs,
		limit,
		standardHeaders: "draft-8",
		legacyHeaders: false,
		passOnStoreError,
		store: store ?? createRedisRateLimitStore(prefix),
		keyGenerator,
		message: {
			success: false,
			message,
		},
	});
}

export const authRateLimit = createRateLimiter(RATE_LIMIT_POLICIES.auth);
export const monitorWriteRateLimit = createRateLimiter(
	RATE_LIMIT_POLICIES.monitorWrite,
);
export const statusPageWriteRateLimit = createRateLimiter(
	RATE_LIMIT_POLICIES.statusPageWrite,
);
export const incidentWriteRateLimit = createRateLimiter(
	RATE_LIMIT_POLICIES.incidentWrite,
);
export const publicStatusRateLimit = createRateLimiter(
	RATE_LIMIT_POLICIES.publicStatus,
);
