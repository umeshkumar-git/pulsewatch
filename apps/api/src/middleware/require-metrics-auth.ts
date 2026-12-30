import type { Request, Response, NextFunction } from "express";
import { timingSafeEqual } from "node:crypto";

import { env } from "../config/env";

export function requireMetricsAuth(
        req: Request,
        res: Response,
        next: NextFunction,
): void {
        const authorization = req.headers.authorization;

        if (!authorization?.startsWith("Bearer ")) {
                res.status(401).json({
                        success: false,
                        message: "Authentication required",
                });
                return;
        }

        const token = authorization.slice(7);

        const provided = Buffer.from(token);
        const expected = Buffer.from(env.METRICS_ACCESS_TOKEN);

        if (
                provided.length !== expected.length ||
                !timingSafeEqual(provided, expected)
        ) {
                res.status(401).json({
                        success: false,
                        message: "Invalid metrics token",
                });
                return;
        }

        next();
}
