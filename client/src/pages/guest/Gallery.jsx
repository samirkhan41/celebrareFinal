import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import api from "../../api/axios.js";

// guest ko login nahi chahiye, browser mein ek random id rakh lete hain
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

  useEffect(() => {
    api
      .get(`/api/events/${eventId}/photos`)
      .then((res) => {
        setEvent(res.data.event);
        setPhotos(res.data.photos);
      })
      .catch(() => setError("Event load nahi hua"));
  }, [eventId]);

  const toggle = (id) =>
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );

  const handlePay = async () => {
    try {
      setLoading(true);
      setError("");
      const res = await api.post("/api/payments", {
        eventId,
        guestId: getGuestId(),
        photoIds: selected,
      });
      navigate(`/pay/${res.data.paymentRequestId}`, { state: res.data });
    } catch (err) {
      setError(err.response?.data?.error || "Payment request fail ho gayi");
    } finally {
      setLoading(false);
    }
  };

  if (!event) return <p style={{ padding: 20 }}>{error || "Loading..."}</p>;

  const total = selected.length * event.pricePerPhoto;

  return (
    <div style={{ maxWidth: 900, margin: "0 auto", padding: 20 }}>
      <h2>{event.name}</h2>
      <p>₹{event.pricePerPhoto} per photo. Photos select karo.</p>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 12 }}>
        {photos.map((p) => (
          <div
            key={p._id}
            onClick={() => toggle(p._id)}
            style={{
              cursor: "pointer",
              border: selected.includes(p._id) ? "3px solid green" : "3px solid transparent",
              borderRadius: 8,
              overflow: "hidden",
            }}
          >
            <img src={p.watermarkedUrl} alt="" style={{ width: "100%", display: "block" }} />
          </div>
        ))}
      </div>

      {error && <p style={{ color: "red" }}>{error}</p>}

      <button
        onClick={handlePay}
        disabled={selected.length === 0 || loading}
        style={{ marginTop: 20, padding: "12px 24px", fontSize: 16 }}
      >
        {loading ? "Please wait..." : `Pay ₹${total} (${selected.length} photos)`}
      </button>
    </div>
  );
}