import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import dotenv from "dotenv";

import Photographer from "../models/Photographer.js";
import {
  createPhotographer,
  getPhotographer,
} from "../controllers/photographerController.js";

dotenv.config();

const mockRes = () => {
  const res = { statusCode: 200, body: null };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (data) => {
    res.body = data;
    return res;
  };
  return res;
};

describe("Photographer Inbox Domain & Persistence", () => {
  const createdIds = [];
  let origInboxDomain;

  before(async () => {
    origInboxDomain = process.env.INBOX_DOMAIN;
    await mongoose.connect(process.env.MONGO_URI);
  });

  after(async () => {
    if (origInboxDomain === undefined) delete process.env.INBOX_DOMAIN;
    else process.env.INBOX_DOMAIN = origInboxDomain;

    if (createdIds.length > 0) {
      await Photographer.deleteMany({ _id: { $in: createdIds } });
    }
    await mongoose.disconnect();
  });

  it("Uses INBOX_DOMAIN=ronitsinha.site, persists inboxEmail in MongoDB, and returns matching email on POST & GET", async () => {
    assert.equal(process.env.INBOX_DOMAIN, "ronitsinha.site");

    const createRes = mockRes();
    await createPhotographer(
      {
        body: {
          name: "Test Domain Studio",
          upiId: "testdomain@slice",
          bankDomains: ["slice.bank.in"],
          accountLast4: "2345",
        },
      },
      createRes
    );

    assert.equal(createRes.statusCode, 201);
    assert.match(createRes.body.inboxEmail, /^ph_[0-9a-f]{6}@ronitsinha\.site$/);
    createdIds.push(createRes.body.photographerId);

    const saved = await Photographer.findById(createRes.body.photographerId).lean();
    assert.ok(saved);
    assert.equal(saved.inboxEmail, createRes.body.inboxEmail);
    assert.equal(`${saved.inboxAlias}@ronitsinha.site`, saved.inboxEmail);

    const getRes = mockRes();
    await getPhotographer({ params: { id: createRes.body.photographerId.toString() } }, getRes);
    assert.equal(getRes.statusCode, 200);
    assert.equal(getRes.body.inboxEmail, saved.inboxEmail);
  });

  it("Reads process.env.INBOX_DOMAIN dynamically (not hardcoded) and trims whitespace / leading @", async () => {
    process.env.INBOX_DOMAIN = "  @custom.example.org  ";

    const createRes = mockRes();
    await createPhotographer(
      { body: { name: "Dynamic Domain Studio", upiId: "dyn@slice" } },
      createRes
    );
    assert.equal(createRes.statusCode, 201);
    assert.match(createRes.body.inboxEmail, /^ph_[0-9a-f]{6}@custom\.example\.org$/);
    createdIds.push(createRes.body.photographerId);

    const saved = await Photographer.findById(createRes.body.photographerId).lean();
    assert.equal(saved.inboxEmail, createRes.body.inboxEmail);
  });

  it("Returns 500 when INBOX_DOMAIN is missing instead of generating @undefined", async () => {
    delete process.env.INBOX_DOMAIN;

    const createRes = mockRes();
    await createPhotographer(
      { body: { name: "Missing Domain Studio", upiId: "miss@slice" } },
      createRes
    );
    assert.equal(createRes.statusCode, 500);
    assert.match(createRes.body.error, /INBOX_DOMAIN/);
  });

  it("Resolves legacy Photographer records without stored inboxEmail using current INBOX_DOMAIN", async () => {
    process.env.INBOX_DOMAIN = "ronitsinha.site";
    const legacy = await Photographer.create({
      name: "Legacy Studio",
      upiId: "legacy@slice",
      inboxAlias: "ph_leg001",
    });
    createdIds.push(legacy._id);

    const getRes = mockRes();
    await getPhotographer({ params: { id: legacy._id.toString() } }, getRes);
    assert.equal(getRes.statusCode, 200);
    assert.equal(getRes.body.inboxEmail, "ph_leg001@ronitsinha.site");
  });
});
