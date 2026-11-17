import { SiteSettings } from "../../models/SiteSettings.model.js";
import { createContentController } from "./contentControllerFactory.js";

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
} = createContentController({
  Model: SiteSettings,
  type: "site-settings",
  singleton: true,
});
