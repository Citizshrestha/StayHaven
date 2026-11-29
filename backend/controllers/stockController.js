import mongoose from "mongoose";
import { StockItem } from "../models/stockItem.schema.js";
import { getReceptionScope, scopeFilter } from "./receptionScope.js";

const getCtx = (req) => getReceptionScope(req);

const VALID_CATEGORIES = [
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
];
const VALID_UNITS = ["kg", "g", "L", "mL", "pcs", "boxes", "bottles", "cans", "bags", "rolls"];

function validateBody(rawBody, { partial = false } = {}) {
  const body = rawBody && typeof rawBody === "object" ? rawBody : {};
  const errors = [];
  if (!partial || body.name !== undefined) {
    if (!body.name || typeof body.name !== "string" || !body.name.trim()) errors.push("Name is required");
    else if (body.name.trim().length > 120) errors.push("Name must be 120 characters or fewer");
  }
  if (!partial || body.category !== undefined) {
    if (!VALID_CATEGORIES.includes(body.category)) errors.push(`Category must be one of: ${VALID_CATEGORIES.join(", ")}`);
  }
  if (!partial || body.unit !== undefined) {
    if (!VALID_UNITS.includes(body.unit)) errors.push(`Unit must be one of: ${VALID_UNITS.join(", ")}`);
  }
  for (const f of ["quantity", "lowStockLevel", "criticalLevel", "unitCost"]) {
    if (body[f] !== undefined && (typeof body[f] !== "number" || body[f] < 0 || !Number.isFinite(body[f]))) {
      errors.push(`${f} must be a non-negative number`);
    }
  }
  if (body.supplier !== undefined && (typeof body.supplier !== "string" || body.supplier.trim().length > 120)) {
    errors.push("Supplier must be text of 120 characters or fewer");
  }
  if (body.notes !== undefined && (typeof body.notes !== "string" || body.notes.trim().length > 1000)) {
    errors.push("Notes must be text of 1000 characters or fewer");
  }
  return errors;
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const sameNameExists = (hotel, name, exceptId) => StockItem.exists({
  hotel,
  name: { $regex: `^${escapeRegex(name.trim())}$`, $options: "i" },
  ...(exceptId ? { _id: { $ne: exceptId } } : {}),
});
const DUPLICATE = "An item with this name is already in stock. Adjust that item instead.";

function pickPayload(rawBody) {
  const body = rawBody && typeof rawBody === "object" ? rawBody : {};
  const allowed = ["name", "category", "quantity", "unit", "lowStockLevel", "criticalLevel", "unitCost", "supplier", "notes"];
  const out = {};
  for (const k of allowed) if (body[k] !== undefined) out[k] = typeof body[k] === "string" ? body[k].trim() : body[k];
  return out;
}

export const getStockItems = async (req, res) => {
  try {
    const filter = scopeFilter(req);
    const items = await StockItem.find(filter).sort({ name: 1 }).lean();
    res.json({ success: true, data: { items } });
  } catch {
    res.status(500).json({ success: false, message: "Failed to load stock items" });
  }
};

export const createStockItem = async (req, res) => {
  try {
    const ctx = getCtx(req);
    if (!ctx.hotel) return res.status(400).json({ success: false, message: "Select a property first" });
    const errors = validateBody(req.body, { partial: false });
    if (errors.length) return res.status(400).json({ success: false, message: errors[0] });
    const payload = pickPayload(req.body);
    if (await sameNameExists(ctx.hotel, payload.name)) return res.status(409).json({ success: false, message: DUPLICATE });
    const item = await StockItem.create({
      ...payload,
      hotel: ctx.hotel,
      company: ctx.company,
    });
    res.status(201).json({ success: true, data: { item } });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ success: false, message: "An item with this name already exists in this property" });
    res.status(500).json({ success: false, message: "Failed to create stock item" });
  }
};

export const updateStockItem = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ success: false, message: "Item not found" });
    const errors = validateBody(req.body, { partial: true });
    if (errors.length) return res.status(400).json({ success: false, message: errors[0] });
    const filter = scopeFilter(req);
    const payload = pickPayload(req.body);
    if (payload.name) {
      const current = await StockItem.findOne({ _id: req.params.id, ...filter }).select("hotel").lean();
      if (!current) return res.status(404).json({ success: false, message: "Item not found" });
      if (await sameNameExists(current.hotel, payload.name, current._id)) return res.status(409).json({ success: false, message: DUPLICATE });
    }
    const item = await StockItem.findOneAndUpdate({ _id: req.params.id, ...filter }, { $set: payload }, { new: true, runValidators: true });
    if (!item) return res.status(404).json({ success: false, message: "Item not found" });
    res.json({ success: true, data: { item } });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ success: false, message: "An item with this name already exists in this property" });
    res.status(500).json({ success: false, message: "Failed to update stock item" });
  }
};

export const deleteStockItem = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ success: false, message: "Item not found" });
    const filter = scopeFilter(req);
    const item = await StockItem.findOneAndDelete({ _id: req.params.id, ...filter });
    if (!item) return res.status(404).json({ success: false, message: "Item not found" });
    res.json({ success: true, message: "Item deleted" });
  } catch {
    res.status(500).json({ success: false, message: "Failed to delete stock item" });
  }
};

export const adjustStockQuantity = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ success: false, message: "Item not found" });
    const { mode, amount } = req.body || {};
    if (!["add", "remove", "set"].includes(mode)) return res.status(400).json({ success: false, message: "mode must be add, remove or set" });
    const qty = Number(amount);
    if (!Number.isFinite(qty) || qty < 0) return res.status(400).json({ success: false, message: "amount must be a non-negative number" });
    const filter = scopeFilter(req);
    const item = await StockItem.findOne({ _id: req.params.id, ...filter });
    if (!item) return res.status(404).json({ success: false, message: "Item not found" });
    let next;
    if (mode === "add") next = item.quantity + qty;
    else if (mode === "remove") next = Math.max(0, item.quantity - qty);
    else next = qty;
    item.quantity = next;
    await item.save();
    res.json({ success: true, data: { item: item.toObject() } });
  } catch {
    res.status(500).json({ success: false, message: "Failed to adjust stock quantity" });
  }
};
