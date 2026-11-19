import express from "express";
import { protect, authorize } from "../../middleware/authMiddleware.js";
import * as c from "../../controllers/content/pages.controller.js";

// FAQ, Privacy Policy and Terms of Service.
const requireSuperAdmin = [protect, authorize("superadmin")];

export const faqRouter = express.Router();
faqRouter.get("/", c.getPublicFaq);
faqRouter.get("/admin", requireSuperAdmin, c.getAdminFaq);
faqRouter.post("/admin", requireSuperAdmin, c.createFaq);
faqRouter.post("/admin/starter", requireSuperAdmin, c.addStarterFaq);
faqRouter.patch("/admin/reorder", requireSuperAdmin, c.reorderFaq);
faqRouter.put("/admin/:id", requireSuperAdmin, c.updateFaq);
faqRouter.delete("/admin/:id", requireSuperAdmin, c.deleteFaq);

export const legalRouter = express.Router();
// Admin routes first so "admin" is never read as a page name.
legalRouter.get("/admin/:kind", requireSuperAdmin, c.getAdminLegal);
legalRouter.get("/admin/:kind/template", requireSuperAdmin, c.getLegalTemplate);
legalRouter.get("/admin/:kind/versions/:version", requireSuperAdmin, c.getAdminLegalVersion);
legalRouter.put("/admin/:kind/draft", requireSuperAdmin, c.saveLegalDraft);
legalRouter.post("/admin/:kind/publish", requireSuperAdmin, c.publishLegal);
legalRouter.post("/admin/:kind/discard", requireSuperAdmin, c.discardLegalDraft);
legalRouter.get("/:kind", c.getPublicLegal);

export const getPagesSummary = c.getPagesSummary;
