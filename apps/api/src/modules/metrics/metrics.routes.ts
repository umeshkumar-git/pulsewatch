import { Router } from "express";

import { requireMetricsAuth } from "../../middleware/require-metrics-auth";
import { getMetricsSnapshot } from "../../utils/metrics";

const router = Router();

router.use(requireMetricsAuth);

router.get("/", (_req, res) => {
        return res.status(200).json({
                success: true,
                data: getMetricsSnapshot(),
        });
});

export default router;
