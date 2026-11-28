import { Router } from "express";

import {
	publicStatusRateLimit,
	statusPageWriteRateLimit,
} from "../../middleware/rate-limit";
import { requireAuth } from "../../middleware/require-auth";

import {
	create,
	list,
	getOne,
	update,
	updateMonitors,
	remove,
	getPublic,
} from "./status-page.controller";

const router = Router();

// Public endpoint: intentionally registered before requireAuth, with IP-based rate limiting.
router.get("/public/:slug", publicStatusRateLimit, getPublic);

// All management endpoints require authentication.
// User-scoped write rate limiters below rely on req.user populated here.
router.use(requireAuth);

router.post("/", statusPageWriteRateLimit, create);
router.get("/", list);
router.get("/:id", getOne);
router.patch("/:id", statusPageWriteRateLimit, update);
router.put("/:id/monitors", statusPageWriteRateLimit, updateMonitors);
router.delete("/:id", statusPageWriteRateLimit, remove);

export default router;
