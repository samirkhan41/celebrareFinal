import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import express from "express";
import mongoose from "mongoose";
import dotenv from "dotenv";

import Photographer from "../models/Photographer.js";
import Event from "../models/Event.js";
import Photo from "../models/Photo.js";
import eventRoutes from "../routes/events.js";
import uploadRoutes from "../routes/uploads.js";

dotenv.config();

describe("Photographer Event Management & Upload APIs", () => {
  let server;
  let baseUrl;
  let photographerId;
  let createdEventId;
  const uploadedFiles = [];

  before(async () => {
    await mongoose.connect(process.env.MONGO_URI);

    const photographer = await Photographer.create({
      name: "Event Test Studio",
      upiId: "eventtest@slice",
      inboxAlias: `ph_evt_${Date.now().toString(16)}`,
      inboxEmail: `ph_evt_${Date.now().toString(16)}@ronitsinha.site`,
      bankDomains: ["slice.bank.in"],
      accountLast4: "4455",
    });
    photographerId = photographer._id;

    const app = express();
    app.use(express.json());
    app.use("/uploads", express.static(path.resolve("uploads")));
    app.use("/api/events", eventRoutes);
    app.use("/api/uploads", uploadRoutes);

    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }

    for (const filename of uploadedFiles) {
      await fs.unlink(path.resolve("uploads", filename)).catch(() => {});
    }

    if (createdEventId) {
      await Photo.deleteMany({ eventId: createdEventId });
      await Event.deleteMany({ _id: createdEventId });
    }
    if (photographerId) {
      await Photographer.deleteMany({ _id: photographerId });
    }
    await mongoose.disconnect();
  });

  it("Validates and creates an event, then lists it with photoCount=0", async () => {
    const invalidRes = await fetch(`${baseUrl}/api/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        photographerId: photographerId.toString(),
        name: "Invalid Event",
        pricePerPhoto: 0,
      }),
    });
    assert.equal(invalidRes.status, 400);

    const createRes = await fetch(`${baseUrl}/api/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        photographerId: photographerId.toString(),
        name: "  Meera Reception  ",
        pricePerPhoto: 120,
      }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.name, "Meera Reception");
    assert.equal(created.pricePerPhoto, 120);
    assert.ok(created._id);
    createdEventId = created._id;

    const missingParamRes = await fetch(`${baseUrl}/api/events`);
    assert.equal(missingParamRes.status, 400);

    const listRes = await fetch(
      `${baseUrl}/api/events?photographerId=${photographerId.toString()}`
    );
    assert.equal(listRes.status, 200);
    const listed = await listRes.json();
    assert.equal(listed.events.length, 1);
    assert.equal(listed.events[0]._id, createdEventId);
    assert.equal(listed.events[0].photoCount, 0);
  });

  it("Uploads original and watermarked binaries, serves them via /uploads, and rejects unsupported types", async () => {
    const badRes = await fetch(`${baseUrl}/api/uploads?variant=original`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "not an image",
    });
    assert.equal(badRes.status, 400);

    const origBytes = Buffer.from("fake-png-original-bytes");
    const origRes = await fetch(`${baseUrl}/api/uploads?variant=original`, {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: origBytes,
    });
    assert.equal(origRes.status, 201);
    const origJson = await origRes.json();
    assert.equal(origJson.storage, "local");
    assert.match(origJson.url, /\/uploads\/original-[0-9a-f-]+\.png$/);
    uploadedFiles.push(path.basename(new URL(origJson.url).pathname));

    const wmBytes = Buffer.from("fake-jpeg-watermarked-bytes");
    const wmRes = await fetch(`${baseUrl}/api/uploads?variant=watermarked`, {
      method: "POST",
      headers: { "Content-Type": "image/jpeg" },
      body: wmBytes,
    });
    assert.equal(wmRes.status, 201);
    const wmJson = await wmRes.json();
    assert.equal(wmJson.storage, "local");
    assert.match(wmJson.url, /\/uploads\/watermarked-[0-9a-f-]+\.jpg$/);
    uploadedFiles.push(path.basename(new URL(wmJson.url).pathname));

    const staticFetch = await fetch(origJson.url);
    assert.equal(staticFetch.status, 200);
    const fetchedBuf = Buffer.from(await staticFetch.arrayBuffer());
    assert.deepEqual(fetchedBuf, origBytes);

    const saveRes = await fetch(`${baseUrl}/api/events/${createdEventId}/photos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        photos: [{ url: origJson.url, watermarkedUrl: wmJson.url }],
      }),
    });
    assert.equal(saveRes.status, 201);
    const saveJson = await saveRes.json();
    assert.equal(saveJson.count, 1);
    assert.equal(saveJson.photos[0].url, origJson.url);
    assert.equal(saveJson.photos[0].watermarkedUrl, wmJson.url);

    const guestGalleryRes = await fetch(`${baseUrl}/api/events/${createdEventId}/photos`);
    assert.equal(guestGalleryRes.status, 200);
    const guestGallery = await guestGalleryRes.json();
    assert.equal(guestGallery.photos.length, 1);
    assert.equal(guestGallery.photos[0].watermarkedUrl, wmJson.url);
    assert.equal(guestGallery.photos[0].url, undefined);

    const listAfterRes = await fetch(
      `${baseUrl}/api/events?photographerId=${photographerId.toString()}`
    );
    const listedAfter = await listAfterRes.json();
    assert.equal(listedAfter.events[0].photoCount, 1);
  });
});
