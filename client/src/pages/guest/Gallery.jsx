
import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import api from "../../api/axios.js";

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

        setError(
          err.response?.data?.error || "Event load nahi hua"
        );
      });

    return () => {
      active = false;
    };
  }, [eventId]);

  // Select / deselect photo
  const toggle = (id) => {
    setSelected((prev) =>
      prev.includes(id)
        ? prev.filter((x) => x !== id)
        : [...prev, id]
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

      // Payment details Pay page ko pass karo
      navigate(`/pay/${paymentData.paymentRequestId}`, {
        state: paymentData,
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
      <p style={{ padding: 20 }}>
        {error || "Loading..."}
      </p>
    );
  }

  const total = selected.length * event.pricePerPhoto;

  return (
    <div style={{ maxWidth: 900, margin: "0 auto", padding: 20 }}>
      <h2>{event.name}</h2>

      <p>
        ₹{event.pricePerPhoto} per photo. Photos select karo.
      </p>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
          gap: 12,
        }}
      >
        {photos.map((p) => {
          const isSelected = selected.includes(p._id);

          return (
            <div
              key={p._id}
              onClick={() => toggle(p._id)}
              style={{
                cursor: "pointer",
                border: isSelected
                  ? "3px solid green"
                  : "3px solid transparent",
                borderRadius: 8,
                overflow: "hidden",
              }}
            >
              <img
                src={p.watermarkedUrl}
                alt="Event photo"
                style={{
                  width: "100%",
                  display: "block",
                }}
              />
            </div>
          );
        })}
      </div>

      {error && (
        <p style={{ color: "red", marginTop: 15 }}>
          {error}
        </p>
      )}

      <button
        onClick={handlePay}
        disabled={selected.length === 0 || loading}
        style={{
          marginTop: 20,
          padding: "12px 24px",
          fontSize: 16,
          cursor:
            selected.length === 0 || loading
              ? "not-allowed"
              : "pointer",
        }}
      >
        {loading
          ? "Please wait..."
          : `Pay ₹${total} (${selected.length} photos)`}
      </button>
    </div>
  );
}
