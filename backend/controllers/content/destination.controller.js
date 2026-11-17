import { Destination } from "../../models/Destination.model.js";
import { createContentController } from "./contentControllerFactory.js";
import { getHotelCountsByCity } from "../../services/publicStatsService.js";

// The number of stays shown for a destination is counted live from approved
// hotels in the city of the same name, so it can't go stale or be inflated.
const withLiveHotelCounts = async (docs) => {
  if (!docs.length) return docs;
  const counts = await getHotelCountsByCity();
  return docs.map((d) => ({
    ...d,
    hotelsCount: counts.get(String(d.name || "").trim().toLowerCase()) || 0,
  }));
};

export const {
  getPublicContent,
  getAdminContent,
  getContentById,
  createContent,
  updateContent,
  deleteContent,
  publishContent,
  unpublishContent,
  reorderContent,
} = createContentController({ Model: Destination, type: "destination", transformPublic: withLiveHotelCounts });
