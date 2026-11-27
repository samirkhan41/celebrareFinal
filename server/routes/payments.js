import { Router } from "express";
import { createPaymentRequest, getPaymentStatus } from "../controllers/paymentController.js";

const router = Router();

router.post("/", createPaymentRequest);
router.get("/:id/status", getPaymentStatus);

export default router;