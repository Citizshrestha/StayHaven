import { NewsletterSubscriber } from "../models/newsletterSubscriber.model.js";
import { asyncHandler } from "../utils/asyncHandler.js";

// Deliberately simple: one @, a dot in the domain, no spaces.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SOURCES = new Set(["footer", "home", "offers", "memberships"]);

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** POST /api/v1/newsletter/subscribe — public */
export const subscribe = asyncHandler(async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    return res.status(400).json({ success: false, message: "Please enter a valid e-mail address." });
  }
  const source = SOURCES.has(req.body?.source) ? req.body.source : "footer";

  const existing = await NewsletterSubscriber.findOne({ email });
  if (existing?.status === "subscribed") {
    // Same answer as a new sign-up, so the form can't be used to check who is subscribed.
    return res.status(200).json({ success: true, message: "Thanks! You're on the list." });
  }
  if (existing) {
    existing.status = "subscribed";
    existing.subscribedAt = new Date();
    existing.unsubscribedAt = undefined;
    existing.source = source;
    await existing.save();
  } else {
    try {
      await NewsletterSubscriber.create({ email, source });
    } catch (err) {
      // Two sign-ups for the same address at the same moment: the other one won.
      if (err?.code !== 11000) throw err;
    }
  }
  return res.status(201).json({ success: true, message: "Thanks! You're on the list." });
});

/** POST /api/v1/newsletter/unsubscribe — public, token from the e-mail link */
export const unsubscribe = asyncHandler(async (req, res) => {
  const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  if (!/^[a-f0-9]{48}$/.test(token)) {
    return res.status(400).json({ success: false, message: "This unsubscribe link is not valid." });
  }
  const sub = await NewsletterSubscriber.findOne({ unsubscribeToken: token });
  if (!sub) return res.status(404).json({ success: false, message: "This unsubscribe link is not valid." });
  if (sub.status !== "unsubscribed") {
    sub.status = "unsubscribed";
    sub.unsubscribedAt = new Date();
    await sub.save();
  }
  return res.json({ success: true, message: "You've been unsubscribed." });
});

/** GET /api/v1/newsletter/subscribers — superadmin */
export const listSubscribers = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 25));
  const filter = {};
  if (req.query.status === "subscribed" || req.query.status === "unsubscribed") filter.status = req.query.status;
  const q = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
  if (q) filter.email = { $regex: escapeRegex(q.toLowerCase()) };

  const [items, total, subscribed] = await Promise.all([
    NewsletterSubscriber.find(filter)
      .select("email status source subscribedAt unsubscribedAt createdAt")
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    NewsletterSubscriber.countDocuments(filter),
    NewsletterSubscriber.countDocuments({ status: "subscribed" }),
  ]);
  return res.json({
    success: true,
    data: items,
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    summary: { subscribed },
  });
});

/** DELETE /api/v1/newsletter/subscribers/:id — superadmin (e.g. a data-removal request) */
export const deleteSubscriber = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!/^[a-f0-9]{24}$/i.test(id)) return res.status(400).json({ success: false, message: "Invalid subscriber id" });
  const deleted = await NewsletterSubscriber.findByIdAndDelete(id);
  if (!deleted) return res.status(404).json({ success: false, message: "Subscriber not found" });
  return res.json({ success: true, message: "Subscriber removed" });
});
