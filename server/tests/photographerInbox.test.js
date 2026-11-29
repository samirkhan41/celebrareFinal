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

  it("Prevents accidental duplicate profile creation without leaking or overwriting existing profile fields", async () => {
    process.env.INBOX_DOMAIN = "ronitsinha.site";
    const uniqueUpi = `guard_${Date.now()}@slc`;

    const firstRes = mockRes();
    await createPhotographer(
      {
        body: {
          name: "Guard Studio",
          upiId: uniqueUpi,
          bankDomains: ["slice.bank.in"],
          accountLast4: "2345",
        },
      },
      firstRes
    );
    assert.equal(firstRes.statusCode, 201);
    createdIds.push(firstRes.body.photographerId);

    // Accidental duplicate with same UPI ID (different case & whitespace + different bankDomains/last4)
    const dupUpiRes = mockRes();
    await createPhotographer(
      {
        body: {
          name: "Attacker Or Retry",
          upiId: `  ${uniqueUpi.toUpperCase()}  `,
          bankDomains: ["evil.example"],
          accountLast4: "9999",
        },
      },
      dupUpiRes
    );
    assert.equal(dupUpiRes.statusCode, 409);
    assert.equal(dupUpiRes.body.code, "DUPLICATE_UPI_ID");
    assert.equal(dupUpiRes.body.photographerId, undefined);
    assert.equal(dupUpiRes.body.inboxEmail, undefined);
    assert.equal(dupUpiRes.body.bankDomains, undefined);
    assert.equal(dupUpiRes.body.accountLast4, undefined);

    // Accidental submission from existing browser session with a different UPI ID
    const sessionDupRes = mockRes();
    await createPhotographer(
      {
        body: {
          name: "Second Attempt",
          upiId: `other_${Date.now()}@slc`,
          existingPhotographerId: firstRes.body.photographerId.toString(),
        },
      },
      sessionDupRes
    );
    assert.equal(sessionDupRes.statusCode, 409);
    assert.equal(sessionDupRes.body.code, "EXISTING_PROFILE_ACTIVE");
    assert.equal(sessionDupRes.body.photographerId, undefined);
    assert.equal(sessionDupRes.body.inboxEmail, undefined);

    // Original record must be completely untouched
    const original = await Photographer.findById(firstRes.body.photographerId).lean();
    assert.deepEqual(original.bankDomains, ["slice.bank.in"]);
    assert.equal(original.accountLast4, "2345");
    assert.equal(original.inboxEmail, firstRes.body.inboxEmail);

    // Explicit intentional confirmNew: true creates a separate profile without mutating original
    const intentionalRes = mockRes();
    await createPhotographer(
      {
        body: {
          name: "Intentional Second Studio",
          upiId: uniqueUpi,
          bankDomains: ["slice.bank.in"],
          accountLast4: "2345",
          confirmNew: true,
        },
      },
      intentionalRes
    );
    assert.equal(intentionalRes.statusCode, 201);
    assert.notEqual(
      intentionalRes.body.photographerId.toString(),
      firstRes.body.photographerId.toString()
    );
    assert.notEqual(intentionalRes.body.inboxEmail, firstRes.body.inboxEmail);
    createdIds.push(intentionalRes.body.photographerId);
  });
});
