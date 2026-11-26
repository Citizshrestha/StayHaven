import { isAllowedImageBuffer, uploadToCloudinary } from "../../middleware/upload.js";
import { logAudit } from "../../middleware/auditLogger.js";

const ALLOWED_SECTIONS = new Set([
  "about",
  "destinations",
  "hero-banners",
  "offers",
  "team",
  "general",
]);

const cloudinaryReady = () => Boolean(
  process.env.CLOUDINARY_CLOUD_NAME &&
  process.env.CLOUDINARY_API_KEY &&
  process.env.CLOUDINARY_API_SECRET
);

/**
 * POST /api/v1/content/upload-image  (superadmin only, multipart field "image")
 * Uploads a CMS image to Cloudinary and returns its secure URL so the superadmin
 * can save it directly onto AboutContent, Destination, HeroBanner, or Offer records.
 */
export const uploadContentImage = async (req, res) => {
  try {
    if (!req.file?.buffer) {
      return res.status(400).json({
        success: false,
        message: "Please choose an image file to upload.",
      });
    }

    if (!isAllowedImageBuffer(req.file.buffer)) {
      return res.status(400).json({
        success: false,
        message: "Only valid JPEG, PNG, or WEBP images are allowed.",
      });
    }

    if (!cloudinaryReady()) {
      return res.status(503).json({
        success: false,
        message: "Image uploads are not configured on the server yet. Paste an image URL instead.",
      });
    }

    const rawSection = String(req.body?.section || "general").trim().toLowerCase();
    const section = ALLOWED_SECTIONS.has(rawSection) ? rawSection : "general";

    const result = await uploadToCloudinary(req.file.buffer, {
      folder: `StayHaven/cms/${section}`,
      transformation: [
        { width: 1800, height: 1400, crop: "limit" },
        { quality: "auto", fetch_format: "auto" },
      ],
    });

    if (!result?.secure_url) {
      return res.status(502).json({
        success: false,
        message: "Could not upload the image. Please try again.",
      });
    }

    await logAudit(
      req.user._id,
      "upload_cms_image",
      "content",
      null,
      null,
      { section, url: result.secure_url },
      req
    );

    return res.status(201).json({
      success: true,
      message: "Image uploaded.",
      data: { url: result.secure_url },
    });
  } catch (error) {
    const status = error?.status || error?.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: error?.message || "Image upload failed.",
    });
  }
};
