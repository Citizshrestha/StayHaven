import express from "express";
import { protect, authorize } from "../middleware/authMiddleware.js";
import { newsletterLimiter, writeOperationLimiter } from "../middleware/rateLimiter.js";
import { csrfProtection } from "../middleware/csrf.js";
import { subscribe, unsubscribe, listSubscribers, deleteSubscriber } from "../controllers/newsletterController.js";

const router = express.Router();

router.post("/subscribe", newsletterLimiter, subscribe);
router.post("/unsubscribe", newsletterLimiter, unsubscribe);

router.get("/subscribers", protect, authorize("superadmin"), listSubscribers);
router.delete("/subscribers/:id", protect, authorize("superadmin"), csrfProtection, writeOperationLimiter, deleteSubscriber);

export default router;
