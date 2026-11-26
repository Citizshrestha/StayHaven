import mongoose from "mongoose";

// Company history shown as a timeline on the About page.
const milestoneSchema = new mongoose.Schema(
  {
    year: { type: String, trim: true, maxlength: 20 },
    title: { type: String, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 500 },
  },
  { _id: false }
);

const teamMemberSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true },
    role: { type: String, trim: true },
    image: { type: String, trim: true },
    bio: { type: String, trim: true },
  },
  { _id: false }
);


const aboutContentSchema = new mongoose.Schema(
  {
    heroImage: {
      type: String,
      trim: true,
    },
    secondaryImage: {
      type: String,
      trim: true,
    },
    companyStory: {
      type: String,
      trim: true,
    },
    mission: {
      type: String,
      trim: true,
    },
    vision: {
      type: String,
      trim: true,
    },
    // Figures (hotels, guests, rating) are computed live by GET /content/stats,
    // so they are not stored here where they could drift or be made up.
    milestones: {
      type: [milestoneSchema],
      default: [],
    },
    teamMembers: {
      type: [teamMemberSchema],
      default: [],
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    status: {
      type: String,
      enum: ["draft", "published"],
      default: "draft",
    },
  },
  { timestamps: true }
);

aboutContentSchema.index({ status: 1, updatedAt: -1 });

export const AboutContent = mongoose.model("AboutContent", aboutContentSchema);
