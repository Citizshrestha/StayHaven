import { FooterContent } from "../../models/FooterContent.model.js";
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
  Model: FooterContent,
  type: "footer",
  singleton: true,
});
