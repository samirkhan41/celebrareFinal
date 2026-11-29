import express, { Router } from "express";
import { uploadImage } from "../controllers/uploadController.js";

const router = Router();

router.post(
  "/",
  express.raw({ type: ["image/*"], limit: "25mb" }),
  uploadImage
);

export default router;
