import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { logger, serializeError } from "../../src/utils/logger";

describe("structured logger", () => {
	let consoleSpy: ReturnType<typeof vi.spyOn>;
	let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		consoleErrorSpy = vi
			.spyOn(console, "error")
			.mockImplementation(() => {});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("outputs a single-line JSON log with required fields", () => {
		logger.info({
			component: "http",
			event: "request.completed",
			message: "Request completed",
		});

		const output = consoleSpy.mock.calls[0][0] as string;
		const parsed = JSON.parse(output);

		expect(parsed).toMatchObject({
			level: "info",
			service: "pulsewatch-api",
			component: "http",
			event: "request.completed",
			message: "Request completed",
		});

		expect(parsed.timestamp).toBeTruthy();
	});

	it("removes undefined fields", () => {
		logger.info({
			component: "test",
			event: "test.event",
			message: "Test",
			optional: undefined,
		});

		const parsed = JSON.parse(consoleSpy.mock.calls[0][0] as string);

		expect(parsed).not.toHaveProperty("optional");
	});

	it("serializes errors with bounded messages", () => {
		const result = serializeError(new Error("A".repeat(300)));

		expect(result.errorName).toBe("Error");
		expect(result.errorMessage).toHaveLength(203);
		expect(result.errorMessage).toMatch(/\.\.\.$/);
	});

	it("handles non-Error values safely", () => {
		expect(serializeError("unexpected failure")).toEqual({});
		expect(serializeError(null)).toEqual({});
		expect(serializeError(undefined)).toEqual({});
	});

	it("writes error events to console.error", () => {
		logger.error({
			component: "test",
			event: "test.failed",
			message: "Test failed",
			error: new Error("Failure"),
		});

		expect(consoleErrorSpy).toHaveBeenCalledOnce();

		const parsed = JSON.parse(consoleErrorSpy.mock.calls[0][0] as string);
		expect(parsed.level).toBe("error");
		expect(parsed.errorName).toBe("Error");
	});
	it("redacts bearer tokens from error messages", () => {
		const result = serializeError(
			new Error("Request failed: Bearer abc123secret"),
		);

		expect(result.errorMessage).not.toContain("abc123secret");
		expect(result.errorMessage).toContain("[REDACTED]");
	});

	it("redacts password and token query parameters", () => {
		const result = serializeError(
			new Error("Connection failed password=secret123 token=abc456"),
		);

		expect(result.errorMessage).not.toContain("secret123");
		expect(result.errorMessage).not.toContain("abc456");
	});

	it("redacts credentials in database connection strings", () => {
		const result = serializeError(
			new Error(
				"Database connection failed: postgres://admin:secret123@db.example.com:5432/app",
			),
		);

		expect(result.errorMessage).not.toContain("secret123");
		expect(result.errorMessage).toContain("[REDACTED]");
	});

	it("does not expose arbitrary fields in serialized log events", () => {
		logger.info({
			component: "test",
			event: "test.event",
			message: "Test",
			password: "secret123",
			authorization: "Bearer abc123",
			metadata: {
				apiKey: "hidden-key",
			},
		});

		const parsed = JSON.parse(consoleSpy.mock.calls[0][0] as string);

		expect(parsed).not.toHaveProperty("password");
		expect(parsed).not.toHaveProperty("authorization");
		expect(parsed).not.toHaveProperty("metadata");
	});

	it("redacts sensitive URL query parameters from error messages", () => {
		const result = serializeError(
			new Error(
				"Request failed: https://example.com/api?token=secret123&key=abc456",
			),
		);

		expect(result.errorMessage).not.toContain("secret123");
		expect(result.errorMessage).not.toContain("abc456");
	});
	it("redacts credentials in Redis connection strings", () => {
		const error = new Error(
			"Redis failed: rediss://default:redisSecret123@redis.example.com:6379",
		);

		logger.error({
			component: "test",
			event: "redis.failed",
			message: "Redis connection failed",
			error,
		});

		expect(consoleErrorSpy).toHaveBeenCalled();

		const output = consoleErrorSpy.mock.calls[0][0] as string;

		expect(output).not.toContain("redisSecret123");
		expect(output).toContain("[REDACTED]");
	});

	it("redacts credentials in SMTP connection strings", () => {
		const error = new Error(
			"SMTP failed: smtp://user:smtpSecret123@mail.example.com:587",
		);

		logger.error({
			component: "test",
			event: "smtp.failed",
			message: "SMTP connection failed",
			error,
		});

		expect(consoleErrorSpy).toHaveBeenCalled();

		const output = consoleErrorSpy.mock.calls[0][0] as string;

		expect(output).not.toContain("smtpSecret123");
		expect(output).toContain("[REDACTED]");
	});
	it("redacts credentials from regular log messages", () => {
		logger.info({
			component: "test",
			event: "connection.info",
			message:
				"Connected to redis://default:messageSecret123@redis.example.com:6379?token=querySecret456",
		});

		const output = consoleSpy.mock.calls[0][0] as string;

		expect(output).not.toContain("messageSecret123");
		expect(output).not.toContain("querySecret456");
		expect(output).toContain("[REDACTED]");
	});

	it("includes notification diagnostic fields in structured logs", () => {
		logger.warn({
			component: "notification-worker",
			event: "notification.failure.classified",
			message: "Notification delivery classified",
			notificationId: "notification-123",
			jobId: "notification-notification-123",
			attemptCount: 3,
			deliveryOutcome: "RETRY",
		});

		const parsed = JSON.parse(consoleSpy.mock.calls[0][0] as string);

		expect(parsed).toMatchObject({
			notificationId: "notification-123",
			jobId: "notification-notification-123",
			attemptCount: 3,
			deliveryOutcome: "RETRY",
		});
	});
});
