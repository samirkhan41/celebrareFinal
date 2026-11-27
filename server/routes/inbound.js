import express, { Router } from "express";
import { workerAuth } from "../middleware/workerAuth.js";
import { handleInboundEmail } from "../controllers/inboundController.js";

const router = Router();
router.post(
  "/",
  workerAuth,
  express.raw({ type: ["message/rfc822", "application/octet-stream"], limit: "5mb" }),
  handleInboundEmail
);

export default router;
