import express from "express";
import { emailPreferencesLimiter } from "../middleware/rateLimiter.js";
import { getEmailPreferences, setEmailPreferences } from "../controllers/guestReminderController.js";

// Public: the "Stop these stay emails" link in every guest reminder. The
// signed token in the link stands in for signing in.
const router = express.Router();
router.get("/preferences", emailPreferencesLimiter, getEmailPreferences);
router.post("/preferences", emailPreferencesLimiter, setEmailPreferences);

export default router;
