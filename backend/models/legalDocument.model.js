import mongoose from "mongoose";

// The Privacy Policy and Terms of Service. A superadmin edits a draft; the
// public page shows only what was last published. Each publish gets a new
// version number and a frozen copy in LegalDocumentVersion, so we can always
// tell which wording a guest agreed to when they signed up.

export const LEGAL_KINDS = ["privacy", "terms"];

export const LEGAL_LIMITS = Object.freeze({
  title: 120,
  intro: 2000,
  heading: 120,
  body: 12000,
  sections: 40,
  changeNote: 300,
});

const sectionSchema = new mongoose.Schema(
  {
    heading: { type: String, trim: true, maxlength: LEGAL_LIMITS.heading, required: true },
    body: { type: String, trim: true, maxlength: LEGAL_LIMITS.body, required: true },
  },
  { _id: false }
);

const contentFields = {
  title: { type: String, trim: true, maxlength: LEGAL_LIMITS.title, default: "" },
  intro: { type: String, trim: true, maxlength: LEGAL_LIMITS.intro, default: "" },
  sections: {
    type: [sectionSchema],
    default: [],
    validate: [(v) => v.length <= LEGAL_LIMITS.sections, `At most ${LEGAL_LIMITS.sections} sections`],
  },
};

const publishedSchema = new mongoose.Schema(
  {
    ...contentFields,
    version: { type: Number, min: 1, required: true },
    publishedAt: { type: Date, required: true },
    publishedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    changeNote: { type: String, trim: true, maxlength: LEGAL_LIMITS.changeNote, default: "" },
  },
  { _id: false }
);

const legalDocumentSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: LEGAL_KINDS, required: true, unique: true },
    draft: { type: new mongoose.Schema(contentFields, { _id: false }), default: () => ({}) },
    draftUpdatedAt: { type: Date },
    draftUpdatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    published: { type: publishedSchema, default: null },
  },
  { timestamps: true }
);

export const LegalDocument = mongoose.model("LegalDocument", legalDocumentSchema);

const legalDocumentVersionSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: LEGAL_KINDS, required: true },
    ...contentFields,
    version: { type: Number, min: 1, required: true },
    publishedAt: { type: Date, required: true },
    publishedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    changeNote: { type: String, trim: true, maxlength: LEGAL_LIMITS.changeNote, default: "" },
  },
  { timestamps: true }
);

// One copy per version; also stops two publishes racing to the same number.
legalDocumentVersionSchema.index({ kind: 1, version: 1 }, { unique: true });

export const LegalDocumentVersion = mongoose.model("LegalDocumentVersion", legalDocumentVersionSchema);
