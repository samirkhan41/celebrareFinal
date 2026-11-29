import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import api from "../../api/axios.js";
import "./Gallery.css";

// Guest ID browser mein save rahegi
const getGuestId = () => {
  let id = localStorage.getItem("guestId");

  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("guestId", id);
  }

  return id;
};

export default function Gallery() {
  const { eventId } = useParams();
  const navigate = useNavigate();

  const [event, setEvent] = useState(null);
  const [photos, setPhotos] = useState([]);
  const [selected, setSelected] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // Load event photos
  useEffect(() => {
    let active = true;

    setEvent(null);
    setPhotos([]);
    setSelected([]);
    setError("");

    api
      .get(`/api/events/${eventId}/photos`)
      .then((res) => {
        if (!active) return;

        setEvent(res.data.event);
        setPhotos(res.data.photos);
      })
      .catch((err) => {
        if (!active) return;

        setError(err.response?.data?.error || "Event load nahi hua");
      });

    return () => {
      active = false;
    };
  }, [eventId]);

  // Select / deselect photo
  const toggle = (id) => {
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleSelectAll = () => {
    if (photos.length === 0) return;
    setSelected((prev) =>
      prev.length === photos.length ? [] : photos.map((p) => p._id)
    );
  };

  // Create payment request
  const handlePay = async () => {
    if (selected.length === 0 || loading) return;

    try {
      setLoading(true);
      setError("");

      const res = await api.post("/api/payments", {
        eventId,
        guestId: getGuestId(),
        photoIds: selected,
      });

      const paymentData = res.data;

      if (!paymentData.paymentRequestId) {
        throw new Error("Payment request ID missing");
      }

      const checkoutMeta = {
        photoCount: selected.length,
        eventName: event?.name || "",
      };

      try {
        sessionStorage.setItem(
          `celebrare_pay_meta_${paymentData.paymentRequestId}`,
          JSON.stringify(checkoutMeta)
        );
      } catch {
        // ignore storage quota errors
      }

      // Payment details Pay page ko pass karo
      navigate(`/pay/${paymentData.paymentRequestId}`, {
        state: { ...paymentData, ...checkoutMeta },
      });
    } catch (err) {
      setError(
        err.response?.data?.error ||
          err.message ||
          "Payment request fail ho gayi"
      );
    } finally {
      setLoading(false);
    }
  };

  if (!event) {
    return (
      <main className="cg-page">
        <div className="cg-state-card">
          {error ? (
            <>
              <h2 style={{ marginTop: 0, color: "#991b1b" }}>Gallery Unavailable</h2>
              <p style={{ marginBottom: 0, color: "#475569" }}>{error}</p>
            </>
          ) : (
            <p style={{ margin: 0, color: "#475569" }}>Loading event gallery...</p>
          )}
        </div>
      </main>
    );
  }

  const total = selected.length * event.pricePerPhoto;
  const allSelected = photos.length > 0 && selected.length === photos.length;

  return (
    <main className="cg-page">
      <div className="cg-container">
        <header className="cg-topbar">
          <div className="cg-brand">
            <span className="cg-brand-mark" aria-hidden="true">
              C
            </span>
            <span>Celebrare</span>
          </div>
          <span className="cg-badge">Watermarked Preview · Instant Unlock After UPI</span>
        </header>

        <section className="cg-hero" aria-label="Event details">
          <div className="cg-hero-info">
            <h1 className="cg-title">{event.name}</h1>
            <p className="cg-subtitle">
              Tap the photos you want in original resolution. Watermarks are removed automatically
              once payment is verified.
            </p>
          </div>
          <div className="cg-hero-actions">
            <span className="cg-price-pill">₹{event.pricePerPhoto} / photo</span>
            {photos.length > 0 && (
              <button
                type="button"
                className="cg-btn-ghost"
                onClick={toggleSelectAll}
                disabled={loading}
              >
                {allSelected ? "Clear Selection" : `Select All (${photos.length})`}
              </button>
            )}
          </div>
        </section>

        {photos.length === 0 ? (
          <div className="cg-empty">
            <h2 style={{ marginTop: 0 }}>No photos uploaded yet</h2>
            <p style={{ marginBottom: 0, color: "#475569" }}>
              Please check back shortly once the photographer adds photos to this event.
            </p>
          </div>
        ) : (
          <section className="cg-grid" aria-label="Event photos">
            {photos.map((p, idx) => {
              const isSelected = selected.includes(p._id);

              return (
                <button
                  key={p._id}
                  type="button"
                  className="cg-photo-card"
                  aria-pressed={isSelected}
                  onClick={() => toggle(p._id)}
                >
                  <div className="cg-media-wrap">
                    <img
                      src={p.watermarkedUrl}
                      alt={`${event.name} photo ${idx + 1}`}
                      loading="lazy"
                    />
                    <span className="cg-check" aria-hidden="true">
                      ✓
                    </span>
                  </div>
                  <div className="cg-card-footer">
                    <span>Photo #{idx + 1}</span>
                    <span>{isSelected ? "Selected" : "Tap to select"}</span>
                  </div>
                </button>
              );
            })}
          </section>
        )}

        {error && (
          <div className="cg-error-banner" role="alert">
            {error}
          </div>
        )}
      </div>

      <div className="cg-checkout-bar">
        <div className="cg-checkout-inner">
          <div className="cg-summary">
            <span className="cg-summary-count">
              {selected.length === 0
                ? "Select 1 or more photos to continue"
                : `${selected.length} ${selected.length === 1 ? "photo" : "photos"} selected`}
            </span>
            <span className="cg-summary-total">
              Total: ₹{total}
            </span>
          </div>

          <button
            type="button"
            className="cg-pay-cta"
            onClick={handlePay}
            disabled={selected.length === 0 || loading}
          >
            {loading
              ? "Creating payment..."
              : selected.length === 0
              ? "Continue to Payment"
              : `Continue to Payment · ₹${total}`}
          </button>
        </div>
      </div>
    </main>
  );
}
