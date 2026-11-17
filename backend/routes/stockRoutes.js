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

router.get("/", authorize("manager", "hoteladmin", "owner"), getStockItems);
router.post("/", receptionWriteLimiter, authorize("manager", "hoteladmin", "owner"), createStockItem);
router.put("/:id", receptionWriteLimiter, authorize("manager", "hoteladmin", "owner"), updateStockItem);
router.delete("/:id", receptionWriteLimiter, authorize("manager", "hoteladmin", "owner"), deleteStockItem);
router.patch("/:id/adjust", receptionWriteLimiter, authorize("manager", "hoteladmin", "owner"), adjustStockQuantity);

export default router;
