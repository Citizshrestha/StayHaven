import { Router } from "express";
import { protect, authorize } from "../middleware/authMiddleware.js";
import { enforcePropertyScope } from "../middleware/propertyScope.js";
import { attachReceptionScope } from "../controllers/receptionScope.js";
import { receptionLimiter, receptionWriteLimiter } from "../middleware/rateLimiter.js";
import { csrfProtection } from "../middleware/csrf.js";
import { sanitizeAll } from "../middleware/sanitization.js";
import {
  getStockItems,
  createStockItem,
  updateStockItem,
  deleteStockItem,
  adjustStockQuantity,
} from "../controllers/stockController.js";

const router = Router();

router.use(sanitizeAll());
router.use(protect);
router.use(receptionLimiter);
router.use(enforcePropertyScope());
router.use(attachReceptionScope);
router.use(csrfProtection);

// Stock / Inventory is the hotel admin's record of what the hotel holds and
// what it is worth. Only hotel admins and owners see or change it; it never
// affects orders, menus, the kitchen, waiters or reception.

router.get("/", authorize("hoteladmin", "owner"), getStockItems);
router.post("/", receptionWriteLimiter, authorize("hoteladmin", "owner"), createStockItem);
router.put("/:id", receptionWriteLimiter, authorize("hoteladmin", "owner"), updateStockItem);
router.delete("/:id", receptionWriteLimiter, authorize("hoteladmin", "owner"), deleteStockItem);
router.patch("/:id/adjust", receptionWriteLimiter, authorize("hoteladmin", "owner"), adjustStockQuantity);

export default router;
