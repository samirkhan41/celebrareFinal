import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import api from "../../api/axios.js";

export default function Download() {
  const { id } = useParams();
  const [photos, setPhotos] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    let active = true;
    const guestId = localStorage.getItem("guestId");

    setLoading(true);
    setError("");
    setPhotos([]);

    api
      .get(`/api/downloads/${id}`, { params: { guestId } })
      .then((res) => {
        if (active) setPhotos(res.data.photos || []);
      })
      .catch((err) => {
        if (!active) return;
        const data = err.response?.data;

        if (err.response?.status === 402) {
          setError(`Payment confirm nahi hua (status: ${data?.status})`);
        } else if (err.response?.status === 403) {
          setError("Ye payment request aapki nahi hai");
        } else {
          setError(data?.error || "Photos load nahi hui");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [id]);

  const downloadOne = async (url, index) => {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Photo ${index + 1} download nahi hui`);
    }

    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = `photo-${index + 1}.jpg`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();

    // Give the browser time to start the download before releasing the blob URL.
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  };

  const handleDownloadOne = async (url, index) => {
    try {
      setError("");
      await downloadOne(url, index);
    } catch (err) {
      setError(err.message || "Download fail ho gaya");
    }
  };

  const downloadAll = async () => {
    try {
      setDownloading(true);
      setError("");

      for (let i = 0; i < photos.length; i++) {
        await downloadOne(photos[i].url, i);
      }
    } catch (err) {
      setError(err.message || "Download fail ho gaya");
    } finally {
      setDownloading(false);
    }
  };

  if (loading) return <p style={{ padding: 20 }}>Loading...</p>;
  if (error && photos.length === 0) {
    return <p style={{ padding: 20, color: "red" }}>{error}</p>;
  }

  return (
    <div style={{ maxWidth: 900, margin: "0 auto", padding: 20 }}>
      <h2>🎉 Aapki photos ({photos.length})</h2>

      {error && <p style={{ color: "red" }}>{error}</p>}

      <button
        onClick={downloadAll}
        disabled={downloading || photos.length === 0}
        style={{ padding: "10px 20px", marginBottom: 16 }}
      >
        {downloading ? "Downloading..." : "Sab download karo"}
      </button>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
          gap: 12,
        }}
      >
        {photos.map((photo, index) => (
          <div key={photo._id}>
            <img
              src={photo.url}
              alt={`Event photo ${index + 1}`}
              style={{ width: "100%", borderRadius: 8 }}
            />
            <button
              onClick={() => handleDownloadOne(photo.url, index)}
              style={{ width: "100%", marginTop: 6 }}
            >
              Download
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
