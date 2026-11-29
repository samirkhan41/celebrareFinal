import { Router } from "express";
import {
  listEventsByPhotographer,
  createEvent,
  addPhotos,
  getEventPhotos,
} from "../controllers/eventController.js";

const router = Router();

router.get("/", listEventsByPhotographer);
router.post("/", createEvent);
router.post("/:eventId/photos", addPhotos);
router.get("/:eventId/photos", getEventPhotos);

export default router;
