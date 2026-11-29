import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import api from "../../api/axios.js";
import "./Download.css";

export default function Download() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [photos, setPhotos] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [downloadingId, setDownloadingId] = useState("");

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

  const handleDownloadOne = async (photo, index) => {
    try {
      setError("");
      setDownloadingId(photo._id);
      await downloadOne(photo.url, index);
    } catch (err) {
      setError(err.message || "Download fail ho gaya");
    } finally {
      setDownloadingId("");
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

  const headerBar = (
    <header className="cd-topbar">
      <div className="cd-brand">
        <span className="cd-brand-mark" aria-hidden="true">
          C
        </span>
        <span>Celebrare</span>
      </div>
      <span className="cd-nav-badge">Original High-Resolution Delivery</span>
    </header>
  );

  if (loading) {
    return (
      <main className="cd-page">
        <div className="cd-container">
          {headerBar}
          <div className="cd-state-card">
            <p style={{ margin: 0, color: "#475569" }}>Loading your unlocked photos...</p>
          </div>
        </div>
      </main>
    );
  }

  if (error && photos.length === 0) {
    return (
      <main className="cd-page">
        <div className="cd-container">
          {headerBar}
          <div className="cd-state-card cd-state-error" role="alert">
            <h2 style={{ marginTop: 0, color: "#991b1b" }}>Unable to Unlock Photos</h2>
            <p style={{ marginBottom: 0, color: "#991b1b" }}>{error}</p>
            <button
              type="button"
              className="cd-state-btn"
              onClick={() => navigate(-1)}
            >
              Go Back
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="cd-page">
      <div className="cd-container">
        {headerBar}

        <section className="cd-hero" aria-label="Payment confirmation and download summary">
          <div className="cd-hero-main">
            <span className="cd-success-icon" aria-hidden="true">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
                <path
                  d="M20 6L9 17L4 12"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <div>
              <h1 className="cd-hero-title">Payment Successful!</h1>
              <p className="cd-hero-subtitle">Your original photos are ready to download</p>
              <span className="cd-count-pill">
                {photos.length} {photos.length === 1 ? "Photo Unlocked" : "Photos Unlocked"}
              </span>
            </div>
          </div>

          <button
            type="button"
            className="cd-download-all-btn"
            onClick={downloadAll}
            disabled={downloading || photos.length === 0}
          >
            {downloading ? "Downloading All..." : "Download All Photos"}
          </button>
        </section>

        {error && (
          <div className="cd-error-banner" role="alert">
            {error}
          </div>
        )}

        <section className="cd-grid" aria-label="Unlocked original photos">
          {photos.map((photo, index) => (
            <article className="cd-photo-card" key={photo._id}>
              <div className="cd-media-wrap">
                <img
                  src={photo.url}
                  alt={`Unlocked original photo ${index + 1}`}
                  loading="lazy"
                />
              </div>
              <div className="cd-card-body">
                <div className="cd-card-meta">
                  <span className="cd-card-title">Photo #{index + 1}</span>
                  <span className="cd-orig-tag">Original</span>
                </div>
                <button
                  type="button"
                  className="cd-download-one-btn"
                  disabled={downloading || downloadingId === photo._id}
                  onClick={() => handleDownloadOne(photo, index)}
                >
                  {downloadingId === photo._id ? "Downloading..." : "Download"}
                </button>
              </div>
            </article>
          ))}
        </section>
      </div>

      <footer className="cd-footer">
        Thank you for using Celebrare · Your high-resolution event memories, delivered securely.
      </footer>
    </main>
  );
}
