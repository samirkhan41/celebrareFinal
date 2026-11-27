import { Router } from "express";
import { getUnlockedPhotos } from "../controllers/downloadController.js";

const router = Router();
router.get("/:paymentRequestId", getUnlockedPhotos);

export default router;