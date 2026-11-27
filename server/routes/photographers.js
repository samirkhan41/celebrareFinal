import { Router } from "express";
import { createPhotographer, getPhotographer } from "../controllers/photographerController.js";

const router = Router();

router.post("/", createPhotographer);
router.get("/:id", getPhotographer);

export default router;