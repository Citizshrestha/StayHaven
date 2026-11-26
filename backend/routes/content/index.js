import express from "express";
import multer from "multer";
import heroBannerRoutes from "./heroBanner.routes.js";
import featuredHotelRoutes from "./featuredHotel.routes.js";
import destinationRoutes from "./destination.routes.js";
import offerRoutes from "./offer.routes.js";
import membershipRoutes from "./membership.routes.js";
import aboutRoutes from "./about.routes.js";
import footerRoutes from "./footer.routes.js";
import siteSettingsRoutes from "./siteSettings.routes.js";
import { getStats } from "../../controllers/content/stats.controller.js";
import { uploadContentImage } from "../../controllers/content/upload.controller.js";
import { faqRouter, legalRouter, getPagesSummary } from "./pages.routes.js";
import { protect, authorize } from "../../middleware/authMiddleware.js";
import { csrfProtection } from "../../middleware/csrf.js";
import { writeOperationLimiter } from "../../middleware/rateLimiter.js";

const router = express.Router();

const CMS_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const cmsImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: CMS_IMAGE_MAX_BYTES, files: 1 },
  fileFilter: (req, file, cb) => (
    ["image/jpeg", "image/png", "image/jpg", "image/webp"].includes(file.mimetype)
      ? cb(null, true)
      : cb(Object.assign(new Error("Only JPEG, PNG, or WEBP images are allowed."), { status: 400 }), false)
  ),
});

const singleCmsImage = (req, res, next) => cmsImageUpload.single("image")(req, res, (err) => {
  if (!err) return next();
  const message = err.code === "LIMIT_FILE_SIZE"
    ? "Image must be 5 MB or smaller."
    : err.message || "Invalid image upload.";
  return res.status(400).json({ success: false, message });
});

// Live figures for the public site (hotel, city and guest counts, average rating).
router.get("/stats", getStats);
// Superadmin CMS photo upload (About Us, Destinations, Hero Banners, Offers, Team).
router.post(
  "/upload-image",
  protect,
  authorize("superadmin"),
  csrfProtection,
  writeOperationLimiter,
  singleCmsImage,
  uploadContentImage
);
router.use("/hero-banners", heroBannerRoutes);
router.use("/featured-hotels", featuredHotelRoutes);
router.use("/destinations", destinationRoutes);
router.use("/offers", offerRoutes);
router.use("/memberships", membershipRoutes);
router.use("/about", aboutRoutes);
router.use("/footer", footerRoutes);
router.use("/site-settings", siteSettingsRoutes);
// FAQ, Privacy Policy and Terms of Service.
router.get("/pages", getPagesSummary);
router.use("/faq", faqRouter);
router.use("/legal", legalRouter);

export default router;
