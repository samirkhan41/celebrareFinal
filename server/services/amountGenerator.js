import PaymentRequest from "../models/PaymentRequest.js";

const shuffle = (arr) => {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
};

const isUniqueAmountCollision = (err) =>
  err?.code === 11000 &&
  (!err.keyPattern || (err.keyPattern.photographerId && err.keyPattern.amount));

export const expireStalePendingRequests = async (photographerId) => {
  await PaymentRequest.updateMany(
    {
      photographerId,
      status: "pending",
      expiresAt: { $lte: new Date() },
    },
    { $set: { status: "expired" } }
  );
};

const getAvailablePaiseOffsets = async (photographerId, basePaise) => {
  const minAmount = Number(((basePaise + 1) / 100).toFixed(2));
  const maxAmount = Number(((basePaise + 99) / 100).toFixed(2));

  const active = await PaymentRequest.find({
    photographerId,
    status: "pending",
    amount: { $gte: minAmount, $lte: maxAmount },
  })
    .select("amount")
    .lean();

  const occupied = new Set(
    active.map((doc) => Math.round(doc.amount * 100) - basePaise)
  );

  const available = [];
  for (let p = 1; p <= 99; p++) {
    if (!occupied.has(p)) available.push(p);
  }
  return shuffle(available);
};

// Picks a random available paise (1..99) for baseAmount (e.g. 500 -> 500.01..500.99)
export const generateUniqueAmount = async (photographerId, baseAmount) => {
  await expireStalePendingRequests(photographerId);
  const basePaise = Math.round(baseAmount * 100);
  const available = await getAvailablePaiseOffsets(photographerId, basePaise);

  if (available.length === 0) {
    const err = new Error(
      "All 99 payment amount slots are currently occupied. Please try again in a few minutes."
    );
    err.statusCode = 409;
    throw err;
  }

  return Number(((basePaise + available[0]) / 100).toFixed(2));
};

// Atomically creates a PaymentRequest with random paise (1..99), retrying on DB unique collisions
export const createUniquePaymentRequest = async ({
  photographerId,
  eventId,
  guestId,
  photoIds,
  baseAmount,
  expiresAt,
}) => {
  await PaymentRequest.init();
  const basePaise = Math.round(baseAmount * 100);

  for (let round = 0; round < 2; round++) {
    await expireStalePendingRequests(photographerId);
    const candidates = await getAvailablePaiseOffsets(photographerId, basePaise);

    if (candidates.length === 0) break;

    for (const paise of candidates) {
      const amount = Number(((basePaise + paise) / 100).toFixed(2));
      try {
        return await PaymentRequest.create({
          photographerId,
          eventId,
          guestId,
          photoIds,
          amount,
          expiresAt,
        });
      } catch (err) {
        if (isUniqueAmountCollision(err)) {
          continue;
        }
        throw err;
      }
    }
  }

  const err = new Error(
    "All 99 payment amount slots are currently occupied. Please try again in a few minutes."
  );
  err.statusCode = 409;
  throw err;
};
