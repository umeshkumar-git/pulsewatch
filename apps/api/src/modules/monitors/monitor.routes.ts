import { Router } from "express";

import { monitorWriteRateLimit } from "../../middleware/rate-limit";
import { requireAuth } from "../../middleware/require-auth";

import {
	create,
	getAll,
	getOne,
	update,
	remove,
	pause,
	resume,
	getUptime,
	getDashboard,
} from "./monitor.controller";

const router = Router();

// Every monitor route requires authentication.
// User-scoped write rate limiters below rely on req.user populated here.
router.use(requireAuth);

router.post("/", monitorWriteRateLimit, create);
router.get("/", getAll);
router.get("/dashboard", getDashboard);

// Keep uptime route before the generic ID route.
router.get("/:id/uptime", getUptime);

router.get("/:id", getOne);
router.patch("/:id", monitorWriteRateLimit, update);
router.delete("/:id", monitorWriteRateLimit, remove);

router.post("/:id/pause", monitorWriteRateLimit, pause);
router.post("/:id/resume", monitorWriteRateLimit, resume);

export default router;
