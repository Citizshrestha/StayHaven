import { HeroBanner, BANNER_PLACEMENTS } from "../../models/HeroBanner.model.js";
import { createContentController } from "./contentControllerFactory.js";

// ?placement=<page>. Missing or unknown values mean the home page. Banners
// saved before placements existed have no value and belong to the home page.
const placementFilter = (req) => {
  const raw = typeof req.query.placement === "string" ? req.query.placement.trim() : "";
  const placement = BANNER_PLACEMENTS.includes(raw) ? raw : "home";
  // $exists is not passed through the schema's setter, so legacy banners match.
  return placement === "home"
    ? { $or: [{ placement: "home" }, { placement: { $exists: false } }, { placement: null }] }
    : { placement };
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
} = createContentController({ Model: HeroBanner, type: "hero-banner", publicFilter: placementFilter });
