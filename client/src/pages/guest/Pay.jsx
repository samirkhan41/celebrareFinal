import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useLocation, useNavigate } from "react-router-dom";
import { QRCodeSVG } from "qrcode.react";
import usePaymentStatus from "../../hooks/usePaymentStatus.js";
import CountdownTimer from "../../components/CountdownTimer.jsx";
import "./Pay.css";

const parseUpiDetails = (upiLink) => {
  if (!upiLink || typeof upiLink !== "string") {
    return { upiId: "", payeeName: "", note: "" };
  }
  try {
    const queryIdx = upiLink.indexOf("?");
    if (queryIdx === -1) return { upiId: "", payeeName: "", note: "" };
    const params = new URLSearchParams(upiLink.slice(queryIdx + 1));
    return {
      upiId: params.get("pa") || "",
      payeeName: params.get("pn") || "",
      note: params.get("tn") || "",
    };
  } catch {
    return { upiId: "", payeeName: "", note: "" };
  }
};

const readStoredMeta = (paymentRequestId) => {
  if (!paymentRequestId) return null;
  try {
    const raw = sessionStorage.getItem(`celebrare_pay_meta_${paymentRequestId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const legacyCopy = (text) => {
  const previousFocus = document.activeElement;
  const field = Object.assign(document.createElement("textarea"), { value: text });
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } finally {
    field.remove();
    previousFocus?.focus?.({ preventScroll: true });
  }
};

export default function Pay() {
  const { id } = useParams();
  const { state } = useLocation();
  const navigate = useNavigate();

  const { status, data, error, refresh } = usePaymentStatus(id);

  // API data takes priority over temporary navigation state
  const info = data ? { ...(state || {}), ...data } : state;

  const [countdownEnded, setCountdownEnded] = useState(false);
  const [copyState, setCopyState] = useState("idle"); // "idle" | "copied" | "failed"
  const copyTimerRef = useRef(null);

  useEffect(() => {
    if (!info?.expiresAt) return;

    const expired = new Date(info.expiresAt).getTime() <= Date.now();
    setCountdownEnded(expired);
  }, [info?.expiresAt]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleExpire = useCallback(() => {
    setCountdownEnded(true);
    refresh();
  }, [refresh]);

  const storedMeta = useMemo(() => readStoredMeta(id), [id]);
  const photoCount = info?.photoCount ?? storedMeta?.photoCount ?? null;
  const eventName = info?.eventName ?? storedMeta?.eventName ?? "";
  const { upiId, payeeName, note } = useMemo(
    () => parseUpiDetails(info?.upiLink),
    [info?.upiLink]
  );

  const handleCopyUpiId = async () => {
    if (!upiId) return;
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);

    try {
      await navigator.clipboard.writeText(upiId);
      setCopyState("copied");
    } catch {
      const ok = legacyCopy(upiId);
      setCopyState(ok ? "copied" : "failed");
    }

    copyTimerRef.current = setTimeout(() => {
      setCopyState("idle");
    }, 2000);
  };

  if (error) {
    return (
      <main className="cp-page">
        <div className="cp-standalone cp-outcome-error" role="alert">
          <h2 className="cp-outcome-title" style={{ color: "#991b1b" }}>
            Payment request error
          </h2>
          <p className="cp-outcome-text" style={{ marginBlock: "10px 18px" }}>
            {error}
          </p>
          <button
            type="button"
            className="cp-secondary-btn"
            onClick={() => navigate(-1)}
          >
            Go Back
          </button>
        </div>
      </main>
    );
  }

  if (!info) {
    return (
      <main className="cp-page">
        <div className="cp-standalone">
          <p className="cp-outcome-text">Loading payment details...</p>
        </div>
      </main>
    );
  }

  const formattedAmount = Number(info.amount).toFixed(2);
  const referenceCode = note || `REQ${String(id || "").slice(-6).toUpperCase()}`;

  return (
    <main className="cp-page">
      <div className="cp-shell">
        <aside className="cp-brand-panel" aria-label="Order summary">
          <div className="cp-brand-top">
            <div className="cp-brand-row">
              <div className="cp-brand-logo">
                <span className="cp-brand-icon" aria-hidden="true">
                  C
                </span>
                <span>Celebrare</span>
              </div>
              <span className="cp-trust-pill">UPI Checkout</span>
            </div>

            <div>
              <h1 className="cp-merchant-title">
                {eventName || payeeName || "Celebrare Event Photos"}
              </h1>
              {payeeName && (
                <p className="cp-merchant-sub">Paying to {payeeName}</p>
              )}
            </div>

            <div className="cp-summary-box">
              {photoCount !== null && (
                <div className="cp-summary-row">
                  <span>Selected Photos</span>
                  <strong>
                    {photoCount} {photoCount === 1 ? "photo" : "photos"}
                  </strong>
                </div>
              )}
              <div className="cp-summary-row">
                <span>Reference</span>
                <strong>{referenceCode}</strong>
              </div>
              <div className="cp-amount-row">
                <span className="cp-amount-label">Total Payable</span>
                <span className="cp-amount-value">₹{formattedAmount}</span>
              </div>
            </div>

            {status === "pending" && info.expiresAt && (
              <div className="cp-timer-box">
                <span className="cp-timer-label">Valid for</span>
                <CountdownTimer
                  expiresAt={info.expiresAt}
                  onExpire={handleExpire}
                  className="cp-countdown-value"
                />
              </div>
            )}
          </div>

          <div className="cp-brand-footer">
            <span>Automatic bank verification</span>
            <span>Secured by Celebrare</span>
          </div>
        </aside>

        <section className="cp-pay-panel" aria-label="UPI payment">
          {status === "pending" && !countdownEnded && (
            <>
              <div className="cp-pay-header">
                <h2 className="cp-pay-title">Scan &amp; Pay ₹{formattedAmount}</h2>
                <span className="cp-exact-pill">Pay exact amount</span>
              </div>

              {info.upiLink ? (
                <>
                  <div className="cp-qr-card">
                    <div className="cp-qr-frame">
                      <QRCodeSVG
                        value={info.upiLink}
                        size={212}
                        level="M"
                      />
                    </div>

                    <a href={info.upiLink} className="cp-upi-btn">
                      Open UPI App
                    </a>
                  </div>

                  {upiId && (
                    <div className="cp-upi-id-box">
                      <div className="cp-upi-id-meta">
                        <span className="cp-upi-id-label">UPI ID</span>
                        <span className="cp-upi-id-value" id="cp-upi-id">
                          {upiId}
                        </span>
                      </div>
                      <div className="cp-copy-wrap">
                        <button
                          type="button"
                          className="cp-copy-btn"
                          data-copied={copyState === "copied" ? "true" : undefined}
                          data-failed={copyState === "failed" ? "true" : undefined}
                          onClick={handleCopyUpiId}
                        >
                          {copyState === "copied" ? "Copied" : "Copy UPI ID"}
                        </button>
                        <span className="cp-copy-status" role="status">
                          {copyState === "copied"
                            ? "Copied!"
                            : copyState === "failed"
                            ? "Copy failed"
                            : ""}
                        </span>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="cp-qr-card">
                  <p className="cp-outcome-text">UPI QR load ho raha hai. Please wait...</p>
                </div>
              )}

              <ol className="cp-steps">
                <li>Open Google Pay, PhonePe, Paytm, BHIM, or any UPI app.</li>
                <li>Scan the QR code or transfer directly to the UPI ID above.</li>
                <li>
                  Enter the exact payable amount <strong>₹{formattedAmount}</strong>.
                </li>
              </ol>

              <div className="cp-auto-note" role="status" aria-live="polite">
                <span className="cp-pulse-dot" aria-hidden="true" />
                <span>
                  Payment verification is automatic. Do not close this page — your photos unlock
                  automatically once your bank confirms the transfer.
                </span>
              </div>
            </>
          )}

          {status === "pending" && countdownEnded && (
            <div className="cp-outcome-card">
              <h2 className="cp-outcome-title">Verifying payment window...</h2>
              <p className="cp-outcome-text">
                Payment expiry verify ho rahi hai. Please wait a moment.
              </p>
            </div>
          )}

          {status === "paid" && (
            <div className="cp-outcome-card cp-outcome-paid" role="status">
              <h2 className="cp-outcome-title" style={{ color: "#166534" }}>
                ✅ Payment successful
              </h2>
              <p className="cp-outcome-text">
                Your payment of <strong>₹{formattedAmount}</strong> has been verified automatically.
                Your original photos are unlocked and ready to download.
              </p>
              <button
                type="button"
                className="cp-primary-btn"
                onClick={() => navigate(`/download/${id}`)}
              >
                Download Photos →
              </button>
            </div>
          )}

          {status === "expired" && (
            <div className="cp-outcome-card cp-outcome-expired" role="alert">
              <h2 className="cp-outcome-title" style={{ color: "#991b1b" }}>
                ⏰ Request expired
              </h2>
              <p className="cp-outcome-text">
                5 minute nikal gaye. Please return to the gallery and start a new payment request.
              </p>
              <button
                type="button"
                className="cp-secondary-btn"
                onClick={() => navigate(-1)}
              >
                Wapas jao
              </button>
            </div>
          )}

          {status === "late_paid" && (
            <div className="cp-outcome-card cp-outcome-late" role="alert">
              <h2 className="cp-outcome-title" style={{ color: "#92400e" }}>
                ⚠️ Payment der se aaya
              </h2>
              <p className="cp-outcome-text">
                Payment 5 minute ke baad mila. Please contact the photographer with reference{" "}
                <strong>{referenceCode}</strong>.
              </p>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
