import { getPublicStats } from "../../services/publicStatsService.js";
import { createLogger } from "../../utils/logger.js";

const logger = createLogger("PublicStats");

/** GET /api/v1/content/stats — public */
export const getStats = async (req, res) => {
  try {
    const data = await getPublicStats();
    res.set("Cache-Control", "public, max-age=300");
    return res.json({ success: true, data });
  } catch (error) {
    logger.error("Failed to compute public stats", { error: error.message });
    return res.status(503).json({ success: false, message: "Figures are unavailable right now." });
  }
};
