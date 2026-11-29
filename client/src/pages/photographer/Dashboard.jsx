import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import api from "../../api/axios.js";
import { uploadOriginalAndWatermarked } from "../../utils/imageUpload.js";
import "./Dashboard.css";

const formatBytes = (bytes) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

export default function Dashboard() {
  const createFormTitleId = useId();
  const eventNameId = useId();
  const priceInputId = useId();
  const fileInputId = useId();
  const progressLabelId = useId();

  const [photographerId, setPhotographerId] = useState(
    () => localStorage.getItem("photographerId") || ""
  );
  const [manualIdInput, setManualIdInput] = useState("");
  const [photographer, setPhotographer] = useState(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState("");

  const [events, setEvents] = useState([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [selectedEventId, setSelectedEventId] = useState("");

  const [eventName, setEventName] = useState("");
  const [pricePerPhoto, setPricePerPhoto] = useState("");
  const [creatingEvent, setCreatingEvent] = useState(false);
  const [createEventError, setCreateEventError] = useState("");
  const [createdEventBanner, setCreatedEventBanner] = useState(null);
  const [copiedKey, setCopiedKey] = useState("");

  const [queuedFiles, setQueuedFiles] = useState([]);
  const queuedFilesRef = useRef([]);
  const fileInputRef = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [overallProgress, setOverallProgress] = useState(0);
  const [uploadStatusText, setUploadStatusText] = useState("");
  const [uploadError, setUploadError] = useState("");
  const [uploadSuccess, setUploadSuccess] = useState("");

  const [eventPhotos, setEventPhotos] = useState([]);
  const [photosLoading, setPhotosLoading] = useState(false);
  const [photosError, setPhotosError] = useState("");

  useEffect(() => {
    queuedFilesRef.current = queuedFiles;
  }, [queuedFiles]);

  useEffect(() => {
    return () => {
      queuedFilesRef.current.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    };
  }, []);

  const selectedEvent = useMemo(
    () => events.find((e) => e._id === selectedEventId) || null,
    [events, selectedEventId]
  );

  const galleryUrlFor = useCallback(
    (eventId) => (eventId ? `${window.location.origin}/event/${eventId}` : ""),
    []
  );

  const loadPhotographerAndEvents = useCallback(async (id) => {
    if (!id) {
      setPhotographer(null);
      setEvents([]);
      setSelectedEventId("");
      return;
    }

    setProfileLoading(true);
    setEventsLoading(true);
    setProfileError("");

    try {
      const [pRes, eRes] = await Promise.all([
        api.get(`/api/photographers/${id}`),
        api.get("/api/events", { params: { photographerId: id } }),
      ]);

      setPhotographer(pRes.data);
      const list = Array.isArray(eRes.data?.events) ? eRes.data.events : [];
      setEvents(list);
      setSelectedEventId((prev) =>
        prev && list.some((e) => e._id === prev) ? prev : list[0]?._id || ""
      );
    } catch (err) {
      setPhotographer(null);
      setEvents([]);
      setProfileError(
        err.response?.data?.error || "Could not load photographer profile. Please check your ID or run Setup."
      );
    } finally {
      setProfileLoading(false);
      setEventsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPhotographerAndEvents(photographerId);
  }, [photographerId, loadPhotographerAndEvents]);

  const loadEventPhotos = useCallback(async (eventId) => {
    if (!eventId) {
      setEventPhotos([]);
      setPhotosError("");
      return;
    }

    setPhotosLoading(true);
    setPhotosError("");
    try {
      const res = await api.get(`/api/events/${eventId}/photos`);
      setEventPhotos(Array.isArray(res.data?.photos) ? res.data.photos : []);
    } catch (err) {
      setPhotosError(err.response?.data?.error || "Failed to load uploaded photos");
      setEventPhotos([]);
    } finally {
      setPhotosLoading(false);
    }
  }, []);

  useEffect(() => {
    loadEventPhotos(selectedEventId);
  }, [selectedEventId, loadEventPhotos]);

  const copyText = async (key, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(""), 2000);
    } catch {
      // ignore clipboard denial
    }
  };

  const handleLoadManualId = (e) => {
    e.preventDefault();
    const trimmed = manualIdInput.trim();
    if (!trimmed) return;
    localStorage.setItem("photographerId", trimmed);
    setPhotographerId(trimmed);
    setManualIdInput("");
  };

  const handleCreateEvent = async (e) => {
    e.preventDefault();
    if (creatingEvent || !photographerId) return;

    const trimmedName = eventName.trim();
    const numericPrice = Number(pricePerPhoto);
    if (!trimmedName || !Number.isFinite(numericPrice) || numericPrice <= 0) {
      setCreateEventError("Please enter a valid event name and positive price per photo.");
      return;
    }

    try {
      setCreatingEvent(true);
      setCreateEventError("");
      setCreatedEventBanner(null);

      const res = await api.post("/api/events", {
        photographerId,
        name: trimmedName,
        pricePerPhoto: numericPrice,
      });

      const created = { ...res.data, photoCount: 0 };
      setEvents((prev) => [created, ...prev]);
      setSelectedEventId(created._id);
      setCreatedEventBanner(created);
      setEventName("");
      setPricePerPhoto("");
    } catch (err) {
      setCreateEventError(err.response?.data?.error || "Failed to create event");
    } finally {
      setCreatingEvent(false);
    }
  };

  const handleFilesSelected = (e) => {
    const files = Array.from(e.target.files || []).filter((f) => f.type.startsWith("image/"));
    if (files.length === 0) return;

    const items = files.map((file) => ({
      id: crypto.randomUUID(),
      file,
      previewUrl: URL.createObjectURL(file),
      progress: 0,
      status: "queued",
      error: "",
    }));

    setQueuedFiles((prev) => [...prev, ...items]);
    setUploadError("");
    setUploadSuccess("");
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const removeQueuedFile = (id) => {
    setQueuedFiles((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((item) => item.id !== id);
    });
  };

  const clearQueuedFiles = () => {
    queuedFiles.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    setQueuedFiles([]);
  };

  const handleUploadPhotos = async () => {
    if (!selectedEventId || queuedFiles.length === 0 || uploading) return;

    setUploading(true);
    setUploadError("");
    setUploadSuccess("");
    setOverallProgress(0);

    const total = queuedFiles.length;
    const uploadedPairs = [];

    try {
      for (let i = 0; i < total; i++) {
        const item = queuedFiles[i];
        setUploadStatusText(`Watermarking & uploading photo ${i + 1} of ${total}...`);

        const pair = await uploadOriginalAndWatermarked({
          file: item.file,
          onProgress: ({ stage, percent }) => {
            setQueuedFiles((prev) =>
              prev.map((q) =>
                q.id === item.id ? { ...q, progress: percent, status: stage } : q
              )
            );
            const combined = Math.round(((i + percent / 100) / total) * 100);
            setOverallProgress(combined);
          },
        });

        uploadedPairs.push(pair);
        setQueuedFiles((prev) =>
          prev.map((q) =>
            q.id === item.id ? { ...q, progress: 100, status: "uploaded" } : q
          )
        );
      }

      setUploadStatusText("Saving photo records to event...");
      const saveRes = await api.post(`/api/events/${selectedEventId}/photos`, {
        photos: uploadedPairs,
      });

      const savedCount = saveRes.data?.count || uploadedPairs.length;
      setOverallProgress(100);
      setUploadStatusText(`Uploaded and saved ${savedCount} photo(s).`);
      setUploadSuccess(`${savedCount} photo(s) uploaded with watermarks and saved to this event.`);

      clearQueuedFiles();
      await loadEventPhotos(selectedEventId);
      setEvents((prev) =>
        prev.map((ev) =>
          ev._id === selectedEventId
            ? { ...ev, photoCount: (ev.photoCount || 0) + savedCount }
            : ev
        )
      );
    } catch (err) {
      setUploadError(
        err.response?.data?.error || err.message || "Photo upload failed. Please try again."
      );
      setUploadStatusText("");
    } finally {
      setUploading(false);
    }
  };

  return (
    <main className="pg-dashboard">
      <header className="pg-header">
        <div>
          <h1>Photographer Event Dashboard</h1>
          <span className="pg-hint">
            Create events, upload photos with automatic watermarks, and share guest gallery links.
          </span>
        </div>
        <nav className="pg-nav-links" aria-label="Photographer navigation">
          <Link className="pg-btn pg-btn-secondary pg-btn-sm" to="/photographer/setup">
            Studio Setup &amp; Forwarding
          </Link>
        </nav>
      </header>

      {!photographerId && (
        <section className="pg-card">
          <h2>Connect Photographer Account</h2>
          <p className="pg-hint">
            No <code>photographerId</code> found in this browser. Complete setup or paste an existing
            Photographer ID below.
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: 12, marginBottom: 16 }}>
            <Link className="pg-btn pg-btn-primary" to="/photographer/setup">
              Go to Photographer Setup
            </Link>
          </div>
          <form onSubmit={handleLoadManualId}>
            <div className="pg-field">
              <label htmlFor="manual-pid">Load existing Photographer ID</label>
              <input
                id="manual-pid"
                className="pg-input"
                type="text"
                value={manualIdInput}
                onChange={(e) => setManualIdInput(e.target.value)}
                placeholder="Paste Photographer ID (e.g. 6b0a...)"
                required
              />
            </div>
            <button type="submit" className="pg-btn pg-btn-secondary">
              Load Dashboard
            </button>
          </form>
        </section>
      )}

      {profileLoading && <p className="pg-card">Loading photographer profile...</p>}

      {profileError && (
        <div className="pg-alert pg-alert-error" role="alert">
          <div>{profileError}</div>
          <div style={{ marginTop: 8 }}>
            <Link to="/photographer/setup">Create a new photographer profile</Link>
          </div>
        </div>
      )}

      {photographer && (
        <>
          <section className="pg-card" aria-label="Photographer profile">
            <h2>Photographer Details</h2>
            <div className="pg-details-grid">
              <div className="pg-detail-item">
                <span className="pg-detail-label">Studio / Name</span>
                <span className="pg-detail-value">{photographer.name}</span>
              </div>
              <div className="pg-detail-item">
                <span className="pg-detail-label">UPI ID</span>
                <span className="pg-detail-value pg-mono">{photographer.upiId}</span>
              </div>
              <div className="pg-detail-item">
                <span className="pg-detail-label">Payment Inbox Email</span>
                <div className="pg-detail-value pg-mono">{photographer.inboxEmail}</div>
                <button
                  type="button"
                  className="pg-btn pg-btn-secondary pg-btn-sm"
                  style={{ marginTop: 6 }}
                  onClick={() => copyText("inbox", photographer.inboxEmail)}
                >
                  {copiedKey === "inbox" ? "Copied ✓" : "Copy Inbox Email"}
                </button>
              </div>
              <div className="pg-detail-item">
                <span className="pg-detail-label">Gmail Forwarding Status</span>
                <div className="pg-detail-value">
                  {photographer.forwardingConfirmation ? (
                    <span style={{ color: "#166534" }}>✓ Verified / Received</span>
                  ) : (
                    <span style={{ color: "#92400e" }}>⚠ Not verified yet</span>
                  )}
                </div>
                {photographer.forwardingConfirmation?.receivedAt && (
                  <div className="pg-hint" style={{ marginTop: 4 }}>
                    Confirmed:{" "}
                    {new Date(photographer.forwardingConfirmation.receivedAt).toLocaleString()}
                  </div>
                )}
              </div>
              <div className="pg-detail-item">
                <span className="pg-detail-label">Bank Domains & ID</span>
                <div className="pg-detail-value">
                  {(photographer.bankDomains || []).join(", ")}
                </div>
                <div className="pg-hint pg-mono" style={{ marginTop: 4 }}>
                  ID: {photographer.photographerId}
                </div>
              </div>
            </div>

            {!photographer.forwardingConfirmation && (
              <div className="pg-alert pg-alert-warning" style={{ marginTop: 14, marginBottom: 0 }} role="alert">
                <strong>Gmail forwarding is not verified for this studio inbox.</strong> Bank
                payment confirmation emails must be forwarded to{" "}
                <code className="pg-mono">{photographer.inboxEmail}</code> — otherwise guest
                payments will not unlock photos.{" "}
                <Link to="/photographer/setup" style={{ fontWeight: 600 }}>
                  View Gmail setup & forwarding status →
                </Link>
              </div>
            )}
          </section>

          <div className="pg-grid-2">
            <section className="pg-card">
              <h2 id={createFormTitleId}>Create Event</h2>
              <form aria-labelledby={createFormTitleId} onSubmit={handleCreateEvent}>
                <div className="pg-field">
                  <label htmlFor={eventNameId}>
                    Event Name <span aria-hidden="true">*</span>
                  </label>
                  <input
                    id={eventNameId}
                    name="name"
                    type="text"
                    className="pg-input"
                    value={eventName}
                    onChange={(e) => {
                      setEventName(e.target.value);
                      if (createEventError) setCreateEventError("");
                    }}
                    placeholder="e.g. Ananya & Rohan Wedding"
                    required
                  />
                </div>

                <div className="pg-field">
                  <label htmlFor={priceInputId}>
                    Price Per Photo (₹) <span aria-hidden="true">*</span>
                  </label>
                  <input
                    id={priceInputId}
                    name="pricePerPhoto"
                    type="number"
                    min="1"
                    step="1"
                    inputMode="numeric"
                    className="pg-input"
                    value={pricePerPhoto}
                    onChange={(e) => {
                      setPricePerPhoto(e.target.value);
                      if (createEventError) setCreateEventError("");
                    }}
                    placeholder="e.g. 50"
                    required
                  />
                </div>

                {createEventError && (
                  <div className="pg-alert pg-alert-error" role="alert">
                    {createEventError}
                  </div>
                )}

                <button
                  type="submit"
                  className="pg-btn pg-btn-primary"
                  disabled={creatingEvent}
                >
                  {creatingEvent ? "Creating Event..." : "Create Event"}
                </button>
              </form>

              {createdEventBanner && (
                <div className="pg-alert pg-alert-success" style={{ marginTop: 16 }} role="status">
                  <div>
                    <strong>Event created:</strong> {createdEventBanner.name} (₹
                    {createdEventBanner.pricePerPhoto}/photo)
                  </div>
                  <div className="pg-share-box">
                    <div>
                      <strong>Event ID:</strong>{" "}
                      <code className="pg-mono">{createdEventBanner._id}</code>
                    </div>
                    <div style={{ marginTop: 6 }}>
                      <strong>Event Gallery URL:</strong>
                      <div className="pg-mono">{galleryUrlFor(createdEventBanner._id)}</div>
                    </div>
                    <div className="pg-code-row">
                      <button
                        type="button"
                        className="pg-btn pg-btn-secondary pg-btn-sm"
                        onClick={() =>
                          copyText("created-url", galleryUrlFor(createdEventBanner._id))
                        }
                      >
                        {copiedKey === "created-url" ? "Copied ✓" : "Copy Gallery URL"}
                      </button>
                      <Link
                        className="pg-btn pg-btn-secondary pg-btn-sm"
                        to={`/event/${createdEventBanner._id}`}
                      >
                        Open Guest Gallery →
                      </Link>
                    </div>
                  </div>
                </div>
              )}
            </section>

            <section className="pg-card">
              <h2>Upload Photos</h2>

              {eventsLoading ? (
                <p className="pg-hint">Loading events...</p>
              ) : events.length === 0 ? (
                <div className="pg-alert pg-alert-info">
                  Create an event on the left first, then select photos to upload.
                </div>
              ) : (
                <>
                  <div className="pg-events-list" role="group" aria-label="Your events">
                    {events.map((ev) => (
                      <button
                        key={ev._id}
                        type="button"
                        className="pg-event-pill"
                        aria-pressed={ev._id === selectedEventId}
                        onClick={() => {
                          setSelectedEventId(ev._id);
                          setUploadSuccess("");
                          setUploadError("");
                        }}
                      >
                        <strong>{ev.name}</strong> · ₹{ev.pricePerPhoto} ({ev.photoCount || 0} photos)
                      </button>
                    ))}
                  </div>

                  {selectedEvent && (
                    <div className="pg-share-box" style={{ marginBottom: 16 }}>
                      <div>
                        <strong>Active Event:</strong> {selectedEvent.name}
                      </div>
                      <div style={{ marginTop: 4 }}>
                        <strong>Event ID:</strong>{" "}
                        <code className="pg-mono">{selectedEvent._id}</code>
                      </div>
                      <div style={{ marginTop: 4 }}>
                        <strong>Guest Gallery URL:</strong>{" "}
                        <span className="pg-mono">{galleryUrlFor(selectedEvent._id)}</span>
                      </div>
                      <div className="pg-code-row">
                        <button
                          type="button"
                          className="pg-btn pg-btn-secondary pg-btn-sm"
                          onClick={() =>
                            copyText("active-url", galleryUrlFor(selectedEvent._id))
                          }
                        >
                          {copiedKey === "active-url" ? "Copied ✓" : "Copy Gallery URL"}
                        </button>
                        <Link
                          className="pg-btn pg-btn-secondary pg-btn-sm"
                          to={`/event/${selectedEvent._id}`}
                        >
                          Open Gallery →
                        </Link>
                      </div>
                    </div>
                  )}

                  <div className="pg-field">
                    <label htmlFor={fileInputId}>Select Multiple Photos</label>
                    <span className="pg-hint">
                      Originals are stored securely for paying guests; watermarked copies are generated
                      automatically for the public gallery.
                    </span>
                    <input
                      ref={fileInputRef}
                      id={fileInputId}
                      type="file"
                      accept="image/*"
                      multiple
                      disabled={uploading}
                      className="pg-file-input"
                      onChange={handleFilesSelected}
                    />
                  </div>

                  {queuedFiles.length > 0 && (
                    <>
                      <div className="pg-code-row">
                        <button
                          type="button"
                          className="pg-btn pg-btn-primary"
                          disabled={uploading || !selectedEventId}
                          onClick={handleUploadPhotos}
                        >
                          {uploading
                            ? `Uploading (${overallProgress}%)...`
                            : `Upload ${queuedFiles.length} Photo(s)`}
                        </button>
                        <button
                          type="button"
                          className="pg-btn pg-btn-secondary"
                          disabled={uploading}
                          onClick={clearQueuedFiles}
                        >
                          Clear Selection
                        </button>
                      </div>

                      <div className="pg-preview-grid" aria-label="Selected photo previews">
                        {queuedFiles.map((item) => (
                          <div key={item.id} className="pg-thumb-card">
                            <img src={item.previewUrl} alt={`Preview of ${item.file.name}`} />
                            <div className="pg-thumb-meta">
                              <span className="pg-thumb-name" title={item.file.name}>
                                {item.file.name}
                              </span>
                              <span className="pg-hint">
                                {formatBytes(item.file.size)} ·{" "}
                                {item.status === "queued"
                                  ? "Ready"
                                  : item.status === "uploaded"
                                  ? "Uploaded"
                                  : `${item.progress}%`}
                              </span>
                              <button
                                type="button"
                                className="pg-btn pg-btn-secondary pg-btn-sm"
                                disabled={uploading}
                                onClick={() => removeQueuedFile(item.id)}
                              >
                                Remove
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </>
                  )}

                  {(uploading || uploadStatusText) && (
                    <div className="pg-progress-wrap">
                      <div id={progressLabelId} className="pg-progress-header">
                        <span role="status" aria-live="polite">
                          {uploadStatusText}
                        </span>
                        <span>{overallProgress}%</span>
                      </div>
                      <progress
                        className="pg-progress"
                        aria-labelledby={progressLabelId}
                        value={overallProgress}
                        max={100}
                      />
                    </div>
                  )}

                  {uploadError && (
                    <div className="pg-alert pg-alert-error" style={{ marginTop: 12 }} role="alert">
                      {uploadError}
                    </div>
                  )}

                  {uploadSuccess && (
                    <div className="pg-alert pg-alert-success" style={{ marginTop: 12 }} role="status">
                      {uploadSuccess}
                    </div>
                  )}
                </>
              )}
            </section>
          </div>

          {selectedEvent && (
            <section className="pg-card">
              <h2>
                Uploaded Photos — {selectedEvent.name} ({eventPhotos.length})
              </h2>
              {photosLoading ? (
                <p className="pg-hint">Loading uploaded photos...</p>
              ) : photosError ? (
                <div className="pg-alert pg-alert-error" role="alert">
                  {photosError}
                </div>
              ) : eventPhotos.length === 0 ? (
                <p className="pg-hint">No photos uploaded for this event yet.</p>
              ) : (
                <div className="pg-photo-grid">
                  {eventPhotos.map((photo, index) => (
                    <div key={photo._id} className="pg-thumb-card">
                      <img
                        src={photo.watermarkedUrl}
                        alt={`${selectedEvent.name} thumbnail ${index + 1}`}
                        loading="lazy"
                      />
                      <div className="pg-thumb-meta">
                        <span className="pg-thumb-name">Photo #{index + 1}</span>
                        <span className="pg-hint pg-mono">{photo._id.slice(-8)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </>
      )}
    </main>
  );
}
