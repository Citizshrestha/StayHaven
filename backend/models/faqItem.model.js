import mongoose from "mongoose";

// Questions and answers on the public FAQ page, written in Content → FAQ.

export const FAQ_CATEGORIES = [
  { value: "booking", label: "Booking a stay" },
  { value: "payments", label: "Payments and prices" },
  { value: "cancellations", label: "Changes and cancellations" },
  { value: "stay", label: "During your stay" },
  { value: "membership", label: "Membership" },
  { value: "account", label: "Your account" },
  { value: "hotels", label: "For hotels" },
];

export const FAQ_CATEGORY_VALUES = FAQ_CATEGORIES.map((c) => c.value);

export const FAQ_LIMITS = Object.freeze({ question: 200, answer: 3000, items: 200 });

const faqItemSchema = new mongoose.Schema(
  {
    question: { type: String, trim: true, required: true, minlength: 5, maxlength: FAQ_LIMITS.question },
    answer: { type: String, trim: true, required: true, minlength: 2, maxlength: FAQ_LIMITS.answer },
    category: { type: String, enum: FAQ_CATEGORY_VALUES, required: true },
    status: { type: String, enum: ["draft", "published"], default: "published" },
    displayOrder: { type: Number, default: 0 },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

faqItemSchema.index({ status: 1, category: 1, displayOrder: 1 });

export const FaqItem = mongoose.model("FaqItem", faqItemSchema);
