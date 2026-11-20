import mongoose from "mongoose";
import { LegalDocument, LegalDocumentVersion, LEGAL_KINDS, LEGAL_LIMITS } from "../../models/legalDocument.model.js";
import { FaqItem, FAQ_CATEGORIES, FAQ_CATEGORY_VALUES, FAQ_LIMITS } from "../../models/faqItem.model.js";
import { LEGAL_TEMPLATES, FAQ_STARTER } from "../../templates/legalTemplates.js";
import { getLegalFacts, fillPlaceholders, unknownPlaceholders, describeFacts } from "../../services/legalFacts.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { AppError } from "../../middleware/errorHandler.js";
import { logAudit } from "../../middleware/auditLogger.js";
import { getIO } from "../../config/socket.js";

// FAQ, Privacy Policy and Terms of Service: public pages plus the superadmin
// editor in Content Management.

const KIND_LABEL = { privacy: "Privacy Policy", terms: "Terms of Service" };

const emitUpdated = (type) => {
  const io = getIO();
  if (io) io.emit("content:updated", { type });
};

const assertKind = (kind) => {
  if (!LEGAL_KINDS.includes(kind)) throw new AppError("Unknown page. Use privacy or terms.", 404);
  return kind;
};

const text = (value) => (typeof value === "string" ? value.replace(/\r\n/g, "\n").trim() : "");

const placeholderError = (names) =>
  new AppError(
    `Unknown placeholder ${names.map((n) => `{{${n}}}`).join(", ")}. Use only the names listed beside the editor.`,
    400
  );

/** Cleans and checks a draft from the editor. Empty sections are dropped. */
const cleanLegalContent = (body = {}) => {
  const title = text(body.title);
  const intro = text(body.intro);
  if (title.length > LEGAL_LIMITS.title) throw new AppError(`The title can be at most ${LEGAL_LIMITS.title} characters.`, 400);
  if (intro.length > LEGAL_LIMITS.intro) throw new AppError(`The introduction can be at most ${LEGAL_LIMITS.intro} characters.`, 400);
  if (body.sections != null && !Array.isArray(body.sections)) throw new AppError("Sections must be a list.", 400);

  const sections = [];
  (body.sections || []).forEach((raw, index) => {
    const heading = text(raw?.heading);
    const sectionBody = text(raw?.body);
    if (!heading && !sectionBody) return;
    const n = index + 1;
    if (!heading) throw new AppError(`Section ${n} needs a heading.`, 400);
    if (!sectionBody) throw new AppError(`Section ${n} ("${heading.slice(0, 40)}") has no text.`, 400);
    if (heading.length > LEGAL_LIMITS.heading) throw new AppError(`The heading of section ${n} can be at most ${LEGAL_LIMITS.heading} characters.`, 400);
    if (sectionBody.length > LEGAL_LIMITS.body) throw new AppError(`Section ${n} can be at most ${LEGAL_LIMITS.body.toLocaleString("en-US")} characters.`, 400);
    sections.push({ heading, body: sectionBody });
  });
  if (sections.length > LEGAL_LIMITS.sections) throw new AppError(`A page can have at most ${LEGAL_LIMITS.sections} sections.`, 400);

  const unknown = unknownPlaceholders([title, intro, ...sections.flatMap((s) => [s.heading, s.body])].join("\n"));
  if (unknown.length) throw placeholderError(unknown);
  return { title, intro, sections };
};

const contentOf = (doc) => ({
  title: doc?.title || "",
  intro: doc?.intro || "",
  sections: (doc?.sections || []).map((s) => ({ heading: s.heading, body: s.body })),
});

const sameContent = (a, b) => JSON.stringify(contentOf(a)) === JSON.stringify(contentOf(b));

const fillContent = (content, facts) => ({
  title: fillPlaceholders(content.title, facts),
  intro: fillPlaceholders(content.intro, facts),
  sections: content.sections.map((s) => ({
    heading: fillPlaceholders(s.heading, facts),
    body: fillPlaceholders(s.body, facts),
  })),
});

const versionSummary = (v) => ({
  version: v.version,
  publishedAt: v.publishedAt,
  changeNote: v.changeNote || "",
});

/** Version numbers currently published, recorded when someone signs up. */
export const currentLegalVersions = async () => {
  const docs = await LegalDocument.find({ "published.version": { $gte: 1 } }).select("kind published.version").lean();
  const out = { terms: null, privacy: null };
  docs.forEach((d) => { out[d.kind] = d.published.version; });
  return out;
};

/* ─────────────── public ─────────────── */

// GET /content/pages — which of the three pages exist (footer, sign-up), plus
// the booking rules the public pages quote, so no page types them in itself.
export const getPagesSummary = asyncHandler(async (req, res) => {
  const [faqCount, legal, facts] = await Promise.all([
    FaqItem.countDocuments({ status: "published" }),
    LegalDocument.find({ "published.version": { $gte: 1 } }).select("kind published.version published.publishedAt").lean(),
    getLegalFacts(),
  ]);
  const data = {
    faq: faqCount, privacy: null, terms: null,
    policy: {
      vatRate: Number(facts.vatRate),
      fullRefundHours: Number(facts.fullRefundHours),
      partRefundHours: Number(facts.partRefundHours),
      partRefundPercent: Number(facts.partRefundPercent),
    },
  };
  legal.forEach((d) => {
    data[d.kind] = { version: d.published.version, publishedAt: d.published.publishedAt };
  });
  res.json({ success: true, data });
});

// GET /content/legal/:kind[?version=N] — the published page, figures filled in.
export const getPublicLegal = asyncHandler(async (req, res) => {
  const kind = assertKind(req.params.kind);
  const doc = await LegalDocument.findOne({ kind }).select("published").lean();
  if (!doc?.published?.version) return res.json({ success: true, data: null });

  const versions = await LegalDocumentVersion.find({ kind }).sort({ version: -1 }).select("version publishedAt changeNote").lean();
  let shown = doc.published;
  if (req.query.version != null && req.query.version !== "") {
    const wanted = Number(req.query.version);
    if (!Number.isInteger(wanted) || wanted < 1) throw new AppError("Version must be a whole number.", 400);
    if (wanted !== doc.published.version) {
      shown = await LegalDocumentVersion.findOne({ kind, version: wanted }).lean();
      if (!shown) throw new AppError(`There is no version ${wanted} of the ${KIND_LABEL[kind]}.`, 404);
    }
  }
  const facts = await getLegalFacts();
  res.json({
    success: true,
    data: {
      kind,
      ...fillContent(contentOf(shown), facts),
      version: shown.version,
      publishedAt: shown.publishedAt,
      changeNote: shown.changeNote || "",
      currentVersion: doc.published.version,
      isCurrent: shown.version === doc.published.version,
      versions: versions.map(versionSummary),
    },
  });
});

// GET /content/faq — published questions grouped by category.
export const getPublicFaq = asyncHandler(async (req, res) => {
  const [items, facts] = await Promise.all([
    FaqItem.find({ status: "published" }).sort({ displayOrder: 1, createdAt: 1 }).select("question answer category updatedAt").lean(),
    getLegalFacts(),
  ]);
  const categories = FAQ_CATEGORIES.map((c) => ({
    ...c,
    items: items
      .filter((i) => i.category === c.value)
      .map((i) => ({ _id: i._id, question: fillPlaceholders(i.question, facts), answer: fillPlaceholders(i.answer, facts) })),
  })).filter((c) => c.items.length > 0);
  const updatedAt = items.reduce((max, i) => (i.updatedAt > max ? i.updatedAt : max), null);
  res.json({ success: true, data: { categories, total: items.length, updatedAt } });
});

/* ─────────────── superadmin: legal pages ─────────────── */

const adminView = async (doc, kind) => {
  const [versions, facts] = await Promise.all([
    LegalDocumentVersion.find({ kind }).sort({ version: -1 }).select("version publishedAt changeNote publishedBy")
      .populate("publishedBy", "fullname email").lean(),
    getLegalFacts(),
  ]);
  const draft = contentOf(doc?.draft);
  return {
    kind,
    label: KIND_LABEL[kind],
    draft,
    draftUpdatedAt: doc?.draftUpdatedAt || null,
    published: doc?.published?.version
      ? { ...contentOf(doc.published), version: doc.published.version, publishedAt: doc.published.publishedAt, changeNote: doc.published.changeNote || "" }
      : null,
    hasUnpublishedChanges: doc?.published?.version ? !sameContent(draft, doc.published) : draft.sections.length > 0 || Boolean(draft.title),
    versions: versions.map((v) => ({ ...versionSummary(v), publishedBy: v.publishedBy?.fullname || v.publishedBy?.email || "" })),
    facts: describeFacts(facts),
    limits: LEGAL_LIMITS,
  };
};

// The draft's last-saved time must match what the editor loaded, so two
// superadmins don't silently overwrite each other.
const assertFresh = (doc, baseUpdatedAt) => {
  if (baseUpdatedAt === undefined) return;
  const current = doc?.draftUpdatedAt ? new Date(doc.draftUpdatedAt).toISOString() : null;
  const base = baseUpdatedAt ? new Date(baseUpdatedAt).toISOString() : null;
  if (current !== base) {
    throw new AppError("Someone else saved this page while you were editing. Reload to see their changes, then make yours again.", 409);
  }
};

// GET /content/legal/admin/:kind
export const getAdminLegal = asyncHandler(async (req, res) => {
  const kind = assertKind(req.params.kind);
  const doc = await LegalDocument.findOne({ kind }).lean();
  res.json({ success: true, data: await adminView(doc, kind) });
});

// GET /content/legal/admin/:kind/template — starting text, not saved.
export const getLegalTemplate = asyncHandler(async (req, res) => {
  const kind = assertKind(req.params.kind);
  res.json({ success: true, data: contentOf(LEGAL_TEMPLATES[kind]) });
});

// GET /content/legal/admin/:kind/versions/:version — a published copy, as written.
export const getAdminLegalVersion = asyncHandler(async (req, res) => {
  const kind = assertKind(req.params.kind);
  const version = Number(req.params.version);
  if (!Number.isInteger(version) || version < 1) throw new AppError("Version must be a whole number.", 400);
  const v = await LegalDocumentVersion.findOne({ kind, version }).populate("publishedBy", "fullname email").lean();
  if (!v) throw new AppError(`Version ${version} not found.`, 404);
  res.json({ success: true, data: { ...contentOf(v), ...versionSummary(v), publishedBy: v.publishedBy?.fullname || v.publishedBy?.email || "" } });
});

// PUT /content/legal/admin/:kind/draft
export const saveLegalDraft = asyncHandler(async (req, res) => {
  const kind = assertKind(req.params.kind);
  const content = cleanLegalContent(req.body);
  const existing = await LegalDocument.findOne({ kind }).lean();
  assertFresh(existing, req.body.baseUpdatedAt);

  const now = new Date();
  const filter = existing
    ? { _id: existing._id, draftUpdatedAt: existing.draftUpdatedAt ?? null }
    : { kind };
  let doc;
  try {
    doc = await LegalDocument.findOneAndUpdate(
      filter,
      { $set: { draft: content, draftUpdatedAt: now, draftUpdatedBy: req.user._id }, $setOnInsert: { kind } },
      { new: true, upsert: !existing, runValidators: true }
    ).lean();
  } catch (err) {
    if (err?.code === 11000) doc = null; // created by someone else a moment ago
    else throw err;
  }
  if (!doc) throw new AppError("Someone else saved this page while you were editing. Reload to see their changes, then make yours again.", 409);

  await logAudit(req.user._id, "legal_draft_save", "legalDocument", kind, null, { sections: content.sections.length }, req);
  res.json({ success: true, message: "Draft saved", data: await adminView(doc, kind) });
});

// POST /content/legal/admin/:kind/publish { changeNote, baseUpdatedAt }
export const publishLegal = asyncHandler(async (req, res) => {
  const kind = assertKind(req.params.kind);
  const changeNote = text(req.body?.changeNote);
  if (changeNote.length > LEGAL_LIMITS.changeNote) throw new AppError(`The change note can be at most ${LEGAL_LIMITS.changeNote} characters.`, 400);

  const doc = await LegalDocument.findOne({ kind }).lean();
  if (!doc) throw new AppError("Save a draft first.", 409);
  assertFresh(doc, req.body?.baseUpdatedAt);

  // Re-check the saved draft: placeholders may have been removed since it was saved.
  const content = cleanLegalContent(doc.draft);
  if (!content.title) throw new AppError("Give the page a title before publishing.", 400);
  if (content.sections.length === 0) throw new AppError("Add at least one section before publishing.", 400);
  const previous = doc.published?.version || 0;
  if (previous && sameContent(content, doc.published)) {
    throw new AppError(`Nothing has changed since version ${previous}.`, 409);
  }
  if (previous && changeNote.length < 3) throw new AppError("Say briefly what changed (at least 3 characters). Guests see this note.", 400);

  const version = previous + 1;
  const publishedAt = new Date();
  const published = { ...content, version, publishedAt, publishedBy: req.user._id, changeNote };

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await LegalDocumentVersion.create([{ kind, ...published }], { session });
      const updated = await LegalDocument.updateOne(
        { _id: doc._id, "published.version": previous || null, draftUpdatedAt: doc.draftUpdatedAt ?? null },
        { $set: { published } },
        { session, runValidators: true }
      );
      if (updated.matchedCount !== 1) throw new AppError("This page was changed while you were publishing. Reload and try again.", 409);
    });
  } catch (err) {
    if (err?.code === 11000) throw new AppError("This page was published by someone else a moment ago. Reload to see it.", 409);
    throw err;
  } finally {
    await session.endSession();
  }

  await logAudit(req.user._id, "legal_publish", "legalDocument", kind, previous ? { version: previous } : null, { version, changeNote }, req);
  emitUpdated("legal");
  const fresh = await LegalDocument.findOne({ kind }).lean();
  res.json({ success: true, message: `${KIND_LABEL[kind]} version ${version} is live`, data: await adminView(fresh, kind) });
});

// POST /content/legal/admin/:kind/discard — throw away the draft, back to what's live.
export const discardLegalDraft = asyncHandler(async (req, res) => {
  const kind = assertKind(req.params.kind);
  const doc = await LegalDocument.findOne({ kind }).lean();
  if (!doc?.published?.version) throw new AppError("This page has never been published, so there is nothing to go back to.", 409);
  assertFresh(doc, req.body?.baseUpdatedAt);
  const updated = await LegalDocument.findOneAndUpdate(
    { _id: doc._id, draftUpdatedAt: doc.draftUpdatedAt ?? null },
    { $set: { draft: contentOf(doc.published), draftUpdatedAt: new Date(), draftUpdatedBy: req.user._id } },
    { new: true }
  ).lean();
  if (!updated) throw new AppError("Someone else saved this page while you were editing. Reload and try again.", 409);
  await logAudit(req.user._id, "legal_draft_discard", "legalDocument", kind, null, { backTo: doc.published.version }, req);
  res.json({ success: true, message: `Draft reset to version ${doc.published.version}`, data: await adminView(updated, kind) });
});

/* ─────────────── superadmin: FAQ ─────────────── */

const cleanFaq = (body = {}, partial = false) => {
  const out = {};
  if (!partial || "question" in body) {
    const question = text(body.question);
    if (question.length < 5) throw new AppError("Write a question of at least 5 characters.", 400);
    if (question.length > FAQ_LIMITS.question) throw new AppError(`A question can be at most ${FAQ_LIMITS.question} characters.`, 400);
    out.question = question;
  }
  if (!partial || "answer" in body) {
    const answer = text(body.answer);
    if (answer.length < 2) throw new AppError("Write an answer.", 400);
    if (answer.length > FAQ_LIMITS.answer) throw new AppError(`An answer can be at most ${FAQ_LIMITS.answer.toLocaleString("en-US")} characters.`, 400);
    out.answer = answer;
  }
  if (!partial || "category" in body) {
    if (!FAQ_CATEGORY_VALUES.includes(body.category)) throw new AppError("Choose a category.", 400);
    out.category = body.category;
  }
  if ("status" in body) {
    if (!["draft", "published"].includes(body.status)) throw new AppError("Status must be draft or published.", 400);
    out.status = body.status;
  }
  const unknown = unknownPlaceholders(`${out.question || ""}\n${out.answer || ""}`);
  if (unknown.length) throw placeholderError(unknown);
  return out;
};

const sameQuestionFilter = (question, category, excludeId) => ({
  category,
  question: { $regex: `^${question.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" },
  ...(excludeId ? { _id: { $ne: excludeId } } : {}),
});

const nextOrder = async (category) => {
  const last = await FaqItem.findOne({ category }).sort({ displayOrder: -1 }).select("displayOrder").lean();
  return (last?.displayOrder ?? -1) + 1;
};

const assertId = (id) => {
  if (!mongoose.isValidObjectId(id)) throw new AppError("Question not found.", 404);
};

// GET /content/faq/admin
export const getAdminFaq = asyncHandler(async (req, res) => {
  const [items, facts] = await Promise.all([
    FaqItem.find({}).sort({ displayOrder: 1, createdAt: 1 }).lean(),
    getLegalFacts(),
  ]);
  res.json({ success: true, data: { items, categories: FAQ_CATEGORIES, facts: describeFacts(facts), limits: FAQ_LIMITS } });
});

// POST /content/faq/admin
export const createFaq = asyncHandler(async (req, res) => {
  const data = cleanFaq(req.body);
  if ((await FaqItem.countDocuments({})) >= FAQ_LIMITS.items) {
    throw new AppError(`The FAQ can hold at most ${FAQ_LIMITS.items} questions. Remove some first.`, 409);
  }
  if (await FaqItem.exists(sameQuestionFilter(data.question, data.category))) {
    throw new AppError("This question is already in that category.", 409);
  }
  const item = await FaqItem.create({ ...data, displayOrder: await nextOrder(data.category), updatedBy: req.user._id });
  await logAudit(req.user._id, "faq_create", "faqItem", item._id, null, { question: item.question, status: item.status }, req);
  emitUpdated("faq");
  res.status(201).json({ success: true, message: "Question added", data: item });
});

// PUT /content/faq/admin/:id
export const updateFaq = asyncHandler(async (req, res) => {
  assertId(req.params.id);
  const data = cleanFaq(req.body, true);
  const before = await FaqItem.findById(req.params.id).lean();
  if (!before) throw new AppError("Question not found. It may have been deleted.", 404);
  const category = data.category || before.category;
  const question = data.question || before.question;
  if (await FaqItem.exists(sameQuestionFilter(question, category, before._id))) {
    throw new AppError("This question is already in that category.", 409);
  }
  // Moving to another category puts it at the end there.
  if (data.category && data.category !== before.category) data.displayOrder = await nextOrder(data.category);
  const item = await FaqItem.findByIdAndUpdate(before._id, { $set: { ...data, updatedBy: req.user._id } }, { new: true, runValidators: true }).lean();
  if (!item) throw new AppError("Question not found. It may have been deleted.", 404);
  await logAudit(req.user._id, "faq_update", "faqItem", item._id, { question: before.question, status: before.status }, { question: item.question, status: item.status }, req);
  emitUpdated("faq");
  res.json({ success: true, message: "Question saved", data: item });
});

// DELETE /content/faq/admin/:id
export const deleteFaq = asyncHandler(async (req, res) => {
  assertId(req.params.id);
  const item = await FaqItem.findByIdAndDelete(req.params.id).lean();
  if (!item) throw new AppError("Question not found. It may already have been deleted.", 404);
  await logAudit(req.user._id, "faq_delete", "faqItem", item._id, { question: item.question, answer: item.answer, category: item.category }, null, req);
  emitUpdated("faq");
  res.json({ success: true, message: "Question deleted" });
});

// PATCH /content/faq/admin/reorder { category, ids } — ids in their new order.
export const reorderFaq = asyncHandler(async (req, res) => {
  const { category, ids } = req.body || {};
  if (!FAQ_CATEGORY_VALUES.includes(category)) throw new AppError("Choose a category.", 400);
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => mongoose.isValidObjectId(id))) {
    throw new AppError("Send the questions in their new order.", 400);
  }
  if (new Set(ids.map(String)).size !== ids.length) throw new AppError("A question appears twice in the new order.", 400);
  const current = await FaqItem.find({ category }).select("_id").lean();
  const currentIds = new Set(current.map((i) => String(i._id)));
  if (current.length !== ids.length || !ids.every((id) => currentIds.has(String(id)))) {
    throw new AppError("The questions in this category changed while you were sorting. Reload and try again.", 409);
  }
  await FaqItem.bulkWrite(ids.map((id, index) => ({ updateOne: { filter: { _id: id }, update: { $set: { displayOrder: index } } } })));
  emitUpdated("faq");
  res.json({ success: true, message: "Order saved" });
});

// POST /content/faq/admin/starter — adds the starter questions that aren't there yet.
export const addStarterFaq = asyncHandler(async (req, res) => {
  const existing = await FaqItem.find({}).select("question category").lean();
  const have = new Set(existing.map((i) => `${i.category}|${i.question.toLowerCase()}`));
  const missing = FAQ_STARTER.filter((q) => !have.has(`${q.category}|${q.question.toLowerCase()}`));
  if (missing.length === 0) throw new AppError("All the starter questions are already in the FAQ.", 409);
  if (existing.length + missing.length > FAQ_LIMITS.items) {
    throw new AppError(`That would take the FAQ past ${FAQ_LIMITS.items} questions. Remove some first.`, 409);
  }
  const orders = {};
  for (const c of FAQ_CATEGORY_VALUES) orders[c] = await nextOrder(c);
  // Added as drafts: a superadmin reads them before guests see them.
  const docs = missing.map((q) => ({ ...q, status: "draft", displayOrder: orders[q.category]++, updatedBy: req.user._id }));
  await FaqItem.insertMany(docs);
  await logAudit(req.user._id, "faq_add_starter", "faqItem", "starter", null, { added: docs.length }, req);
  res.status(201).json({ success: true, message: `${docs.length} starter question${docs.length === 1 ? "" : "s"} added as drafts`, data: { added: docs.length } });
});
