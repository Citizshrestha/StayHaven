import mongoose from "mongoose";

const stockItemSchema = new mongoose.Schema(
  {
    hotel: { type: mongoose.Schema.Types.ObjectId, ref: "Hotel", required: true, index: true },
    company: { type: mongoose.Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    category: {
      type: String,
      required: true,
      enum: [
        "Beverages",
        "Dairy",
        "Meat & Poultry",
        "Vegetables & Fruits",
        "Grains & Cereals",
        "Spices & Condiments",
        "Cleaning Supplies",
        "Linen & Towels",
        "Electronics & Equipment",
        "Miscellaneous",
      ],
    },
    quantity: { type: Number, required: true, min: 0, default: 0 },
    unit: {
      type: String,
      required: true,
      enum: ["kg", "g", "L", "mL", "pcs", "boxes", "bottles", "cans", "bags", "rolls"],
      default: "pcs",
    },
    lowStockLevel: { type: Number, required: true, min: 0, default: 10 },
    criticalLevel: { type: Number, required: true, min: 0, default: 5 },
    unitCost: { type: Number, required: true, min: 0, default: 0 },
    supplier: { type: String, trim: true, default: "" },
    notes: { type: String, trim: true, maxlength: 1000, default: "" },
  },
  { timestamps: true }
);

stockItemSchema.index({ hotel: 1, name: 1 });
stockItemSchema.index({ hotel: 1, category: 1 });
stockItemSchema.index({ company: 1, createdAt: -1 });

export const StockItem = mongoose.model("StockItem", stockItemSchema);
