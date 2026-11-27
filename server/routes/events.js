import { Router } from "express";
import { createEvent, addPhotos, getEventPhotos } from "../controllers/eventController.js";

const router = Router();

router.post("/", createEvent);
router.post("/:eventId/photos", addPhotos);
router.get("/:eventId/photos", getEventPhotos);

export default router;
