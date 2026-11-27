import { authenticate } from "mailauth";

export const verifyDkim = async (raw, trustedDomains) => {
  try {
    const { dkim } = await authenticate(raw, { trustReceived: true });
    const results = dkim?.results || [];

    if (results.length === 0 || results.every((r) => r.status?.result === "none")) {
      return { ok: false, reason: "no DKIM signature" };
    }

    const good = results.find(
      (r) =>
        r.status?.result === "pass" &&
        trustedDomains.some(
          (d) => r.signingDomain === d || r.signingDomain?.endsWith("." + d)
        )
    );

    if (good) return { ok: true, domain: good.signingDomain };

    return {
      ok: false,
      reason: `signature not valid for trusted domain (${results
        .map((r) => `${r.signingDomain}:${r.status?.result}`)
        .join(", ")})`,
    };
  } catch (err) {
    return { ok: false, reason: `dkim error: ${err.message}` };
  }
};