import { closeMonitorScheduler } from "./queues/monitor-scheduler";
import { closeNotificationScheduler } from "./queues/notification-scheduler";
import { prisma } from "./config/database";
import app from "./app";
import { env } from "./config/env";
import { closeRedisClient } from "./config/redis";
import { logger } from "./utils/logger";

const server = app.listen(env.PORT, "0.0.0.0", () => {
  logger.info({
    component: "api-server",
    event: "api.server.started",
    message: `PulseWatch API started (environment=${env.NODE_ENV}, port=${env.PORT})`,
  });
});
let isShuttingDown = false;

async function shutdown(signal: string) {
  if (isShuttingDown) {
    logger.warn({
      component: "api-server",
      event: "api.server.shutdown_already_in_progress",
      message: "Shutdown already in progress; ignoring additional signal",
    });
    return;
  }

  isShuttingDown = true;
  logger.info({
    component: "api-server",
    event: "api.server.shutdown_started",
    message: `API server shutdown started (${signal})`,
  });

  server.close(async (error) => {
    if (error) {
      logger.error({
        component: "api-server",
        event: "api.server.close_failed",
        message: "Server shutdown failed",
        error,
      });
      process.exitCode = 1;
    }

    try {
      await closeMonitorScheduler();
      logger.info({
        component: "api-server",
        event: "api.server.monitor_scheduler_closed",
        message: "Monitor scheduler closed",
      });
    } catch (cleanupError) {
      logger.error({
        component: "api-server",
        event: "api.server.monitor_scheduler_close_failed",
        message: "Monitor scheduler shutdown failed",
        error: cleanupError,
      });
      process.exitCode = 1;
    }

    try {
      await closeNotificationScheduler();
      logger.info({
        component: "api-server",
        event: "api.server.notification_scheduler_closed",
        message: "Notification scheduler closed",
      });
    } catch (cleanupError) {
      logger.error({
        component: "api-server",
        event: "api.server.notification_scheduler_close_failed",
        message: "Notification scheduler shutdown failed",
        error: cleanupError,
      });
      process.exitCode = 1;
    }

    try {
      await closeRedisClient();
      logger.info({
        component: "api-server",
        event: "api.server.redis_disconnected",
        message: "Redis client disconnected",
      });
    } catch (cleanupError) {
      logger.error({
        component: "api-server",
        event: "api.server.redis_disconnect_failed",
        message: "Redis shutdown failed",
        error: cleanupError,
      });
      process.exitCode = 1;
    }

    try {
      await prisma.$disconnect();
      logger.info({
        component: "api-server",
        event: "api.server.database_disconnected",
        message: "Database disconnected",
      });
    } catch (cleanupError) {
      logger.error({
        component: "api-server",
        event: "api.server.database_disconnect_failed",
        message: "Database shutdown failed",
        error: cleanupError,
      });
      process.exitCode = 1;
    }

    logger.info({
      component: "api-server",
      event: "api.server.shutdown_completed",
      message: "Server shutdown completed",
    });
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
