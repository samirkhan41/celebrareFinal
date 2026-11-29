import Event from "../models/Event.js";
import Photo from "../models/Photo.js";
import Photographer from "../models/Photographer.js";

// GET /api/events?photographerId=...
export const listEventsByPhotographer = async (req, res) => {
  try {
    const { photographerId } = req.query;
    if (!photographerId) {
      return res.status(400).json({ error: "photographerId query parameter required" });
    }

    const events = await Event.find({ photographerId }).sort({ createdAt: -1 }).lean();
    const eventIds = events.map((e) => e._id);
    const counts = eventIds.length
      ? await Photo.aggregate([
          { $match: { eventId: { $in: eventIds } } },
          { $group: { _id: "$eventId", count: { $sum: 1 } } },
        ])
      : [];
    const countMap = new Map(counts.map((c) => [c._id.toString(), c.count]));

    res.json({
      events: events.map((e) => ({
        ...e,
        photoCount: countMap.get(e._id.toString()) || 0,
      })),
    });
  } catch (err) {
    if (err.name === "CastError") {
      return res.status(400).json({ error: "Invalid photographerId" });
    }
    res.status(500).json({ error: err.message });
  }
};

// POST /api/events
export const createEvent = async (req, res) => {
  try {
    const { photographerId, name, pricePerPhoto } = req.body;
    const trimmedName = typeof name === "string" ? name.trim() : "";
    const numericPrice = Number(pricePerPhoto);

    if (!photographerId || !trimmedName || !Number.isFinite(numericPrice) || numericPrice <= 0) {
      return res
        .status(400)
        .json({ error: "photographerId, name, and positive pricePerPhoto required" });
    }

    const photographer = await Photographer.findById(photographerId);
    if (!photographer) return res.status(404).json({ error: "Photographer not found" });

    const event = await Event.create({
      photographerId,
      name: trimmedName,
      pricePerPhoto: numericPrice,
    });
    res.status(201).json(event);
  } catch (err) {
    if (err.name === "CastError") {
      return res.status(400).json({ error: "Invalid photographerId" });
    }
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

    const validPhotos = photos.every(
      (p) =>
        p &&
        typeof p.url === "string" &&
        p.url.trim().length > 0 &&
        typeof p.watermarkedUrl === "string" &&
        p.watermarkedUrl.trim().length > 0
    );
    if (!validPhotos) {
      return res.status(400).json({ error: "Each photo requires url and watermarkedUrl" });
    }

    const event = await Event.findById(eventId);
    if (!event) return res.status(404).json({ error: "Event not found" });

    const docs = photos.map((p) => ({
      url: p.url.trim(),
      watermarkedUrl: p.watermarkedUrl.trim(),
      eventId,
    }));
    const created = await Photo.insertMany(docs);
    res.status(201).json({ count: created.length, photos: created });
  } catch (err) {
    if (err.name === "CastError") {
      return res.status(400).json({ error: "Invalid eventId" });
    }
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
