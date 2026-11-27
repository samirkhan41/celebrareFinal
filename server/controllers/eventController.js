import Event from "../models/Event.js";
import Photo from "../models/Photo.js";
import Photographer from "../models/Photographer.js";

// POST /api/events
export const createEvent = async (req, res) => {
  try {
    const { photographerId, name, pricePerPhoto } = req.body;

    if (!photographerId || !name || !pricePerPhoto) {
      return res.status(400).json({ error: "photographerId, name, pricePerPhoto required" });
    }

    const photographer = await Photographer.findById(photographerId);
    if (!photographer) return res.status(404).json({ error: "Photographer not found" });

    const event = await Event.create({ photographerId, name, pricePerPhoto });
    res.status(201).json(event);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

// POST /api/events/:eventId/photos
// body: { photos: [{ url, watermarkedUrl }, ...] }
export const addPhotos = async (req, res) => {
  try {
    const { eventId } = req.params;
    const { photos } = req.body;

    if (!Array.isArray(photos) || photos.length === 0) {
      return res.status(400).json({ error: "photos array required" });
    }

    const event = await Event.findById(eventId);
    if (!event) return res.status(404).json({ error: "Event not found" });

    const docs = photos.map((p) => ({ ...p, eventId }));
    const created = await Photo.insertMany(docs);
    res.status(201).json({ count: created.length, photos: created });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

// GET /api/events/:eventId/photos  (guest gallery: sirf watermarked dikhao)
export const getEventPhotos = async (req, res) => {
  try {
    const photos = await Photo.find({ eventId: req.params.eventId }).select("_id watermarkedUrl");
    const event = await Event.findById(req.params.eventId);
    if (!event) return res.status(404).json({ error: "Event not found" });

    res.json({
      event: { id: event._id, name: event.name, pricePerPhoto: event.pricePerPhoto },
      photos,
    });
  } catch (err) {
    res.status(400).json({ error: "Invalid id" });
  }
};