import { Router } from "express";

import { register, login, refresh, logout, getMe } from "./auth.controller";

import { authRateLimit } from "../../middleware/rate-limit";
import { requireAuth } from "../../middleware/require-auth";

const router = Router();

router.post("/register", authRateLimit, register);
router.post("/login", authRateLimit, login);
router.post("/refresh", authRateLimit, refresh);
router.post("/logout", logout);

router.get("/me", requireAuth, getMe);

export default router;
