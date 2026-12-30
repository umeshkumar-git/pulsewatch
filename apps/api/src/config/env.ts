import dotenv from "dotenv";
import { z } from "zod";
import path from "node:path";

const envFile =
	process.env.NODE_ENV === "test"
		? path.resolve(__dirname, "../../../.env.test")
		: path.resolve(__dirname, "../../../../.env");

dotenv.config({
	path: envFile,
});
if (
	process.env.NODE_ENV === "test" &&
	!process.env.DATABASE_URL?.includes("/pulsewatch_test")
) {
	throw new Error("Integration tests must use the pulsewatch_test database");
}

const envSchema = z.object({
        NODE_ENV: z
                .enum(["development", "production", "test"])
                .default("development"),

        MONITOR_SCHEDULER_MODE: z
                .enum(["bullmq", "github-actions"])
                .default("bullmq"),

        NOTIFICATION_DELIVERY_MODE: z
                .enum(["bullmq", "github-actions"])
                .default("bullmq"),

        PORT: z.coerce.number().int().positive().default(5000),

	WEB_URL: z.string().url(),

	DATABASE_URL: z.string().min(1),

	REDIS_URL: z.string().min(1),

	ACCESS_TOKEN_SECRET: z.string().min(32),
	METRICS_ACCESS_TOKEN: z.string().min(32),

	ACCESS_TOKEN_EXPIRES_IN: z.string().default("15m"),

	REFRESH_TOKEN_DAYS: z.coerce.number().int().positive().default(7),
	SMTP_HOST: z.string().optional(),

	SMTP_PORT: z.coerce.number().int().positive().default(465),

	SMTP_SECURE: z
		.enum(["true", "false"])
		.default("true")
		.transform((value) => value === "true"),

	SMTP_USER: z.string().optional(),

	SMTP_PASS: z.string().optional(),

	NOTIFICATION_FROM: z.string().optional(),
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
	console.error(
		"Invalid environment configuration:",
		parsedEnv.error.flatten().fieldErrors,
	);

	process.exit(1);
}

export const env = parsedEnv.data;
