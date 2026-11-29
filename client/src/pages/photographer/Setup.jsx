import { useCallback, useEffect, useId, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import api from "../../api/axios.js";
import "./Setup.css";

const BANKS = {
  SLICE: ["slice.bank.in"],
  HDFC: ["hdfcbank.net"],
  SBI: ["sbi.co.in"],
  ICICI: ["icicibank.com"],
};

export default function Setup() {
  const navigate = useNavigate();
  const nameInputId = useId();
  const upiInputId = useId();
  const bankSelectId = useId();
  const last4InputId = useId();

  const [savedId, setSavedId] = useState(
    () => localStorage.getItem("photographerId")?.trim() || ""
  );
  const [form, setForm] = useState({ name: "", upiId: "", bank: "SLICE", accountLast4: "" });
  const [result, setResult] = useState(null);
  const [existingLoading, setExistingLoading] = useState(() =>
    Boolean(localStorage.getItem("photographerId")?.trim())
  );
  const [existingError, setExistingError] = useState("");
  const [showNewForm, setShowNewForm] = useState(
    () => !localStorage.getItem("photographerId")?.trim()
  );
  const [duplicateConflict, setDuplicateConflict] = useState(false);

  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmation, setConfirmation] = useState(null);
  const [codeCopied, setCodeCopied] = useState(false);

  const loadExistingProfile = useCallback(async (id) => {
    if (!id) {
      setExistingLoading(false);
      setResult(null);
      setShowNewForm(true);
      return;
    }

    setExistingLoading(true);
    setExistingError("");
    try {
      const res = await api.get(`/api/photographers/${id}`);
      setResult(res.data);
      const fc = res.data?.forwardingConfirmation;
      setConfirmation(fc && (fc.code || fc.link) ? fc : null);
      setShowNewForm(false);
    } catch (err) {
      setResult(null);
      setExistingError(
        err.response?.data?.error ||
          "Could not load the saved photographer profile. You can retry or register a new studio."
      );
      setShowNewForm(false);
    } finally {
      setExistingLoading(false);
    }
  }, []);

  useEffect(() => {
    if (savedId) {
      loadExistingProfile(savedId);
    }
  }, [savedId, loadExistingProfile]);

  const onChange = (e) => {
    setForm({ ...form, [e.target.name]: e.target.value });
    if (duplicateConflict) setDuplicateConflict(false);
    if (error) setError("");
  };

  const submit = async (confirmNew = false) => {
    if (!form.name.trim() || !form.upiId.trim() || loading) return;

    try {
      setLoading(true);
      setError("");
      setDuplicateConflict(false);
      setConfirmation(null);

      const res = await api.post("/api/photographers", {
        name: form.name.trim(),
        upiId: form.upiId.trim(),
        bankDomains: BANKS[form.bank],
        accountLast4: form.accountLast4.trim() || undefined,
        ...(savedId && !confirmNew ? { existingPhotographerId: savedId } : {}),
        ...(confirmNew ? { confirmNew: true } : {}),
      });

      localStorage.setItem("photographerId", res.data.photographerId);
      setSavedId(res.data.photographerId);
      setResult(res.data);
      setShowNewForm(false);
    } catch (err) {
      if (err.response?.status === 409) {
        setDuplicateConflict(true);
      }
      setError(err.response?.data?.error || "Setup fail ho gaya");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!result?.photographerId) return undefined;
    if (confirmation?.code || confirmation?.link) return undefined;

    let cancelled = false;
    let timer;

    const pollConfirmation = async () => {
      try {
        const res = await api.get(`/api/photographers/${result.photographerId}`);
        if (cancelled) return;
        const fc = res.data?.forwardingConfirmation;
        if (fc && (fc.code || fc.link)) {
          setConfirmation(fc);
          return;
        }
      } catch {
        // ignore transient poll errors while waiting for Gmail confirmation
      }
      if (!cancelled) {
        timer = setTimeout(pollConfirmation, 4000);
      }
    };

    pollConfirmation();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [result?.photographerId, confirmation]);

  const copy = async () => {
    await navigator.clipboard.writeText(result.inboxEmail);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const copyCode = async () => {
    if (!confirmation?.code) return;
    await navigator.clipboard.writeText(confirmation.code);
    setCodeCopied(true);
    setTimeout(() => setCodeCopied(false), 2000);
  };

  const startNewStudioFlow = () => {
    setError("");
    setDuplicateConflict(false);
    setShowNewForm(true);
  };

  const renderTopbar = () => (
    <header className="cs-topbar">
      <Link className="cs-brand" to="/">
        <span className="cs-brand-mark" aria-hidden="true">
          C
        </span>
        <span>Celebrare</span>
      </Link>
      <nav className="cs-nav-actions" aria-label="Studio setup navigation">
        <span className="cs-nav-badge">Photographer Onboarding</span>
        {savedId && (
          <Link className="cs-nav-link" to="/photographer/dashboard">
            Dashboard →
          </Link>
        )}
      </nav>
    </header>
  );

  const renderBrandPanel = () => (
    <aside className="cs-brand-panel" aria-label="Celebrare studio onboarding overview">
      <div>
        <span className="cs-pill">Celebrare for Studios</span>
        <h1 className="cs-hero-heading">Set Up Your Photography Studio</h1>
        <p className="cs-hero-copy">
          Receive direct UPI payments from event guests with automatic bank email verification and
          instant original photo unlocking.
        </p>

        <ol className="cs-feature-list">
          <li className="cs-feature-item">
            <span className="cs-feature-num" aria-hidden="true">
              1
            </span>
            <span>Link your UPI ID and bank to generate a dedicated payment inbox address.</span>
          </li>
          <li className="cs-feature-item">
            <span className="cs-feature-num" aria-hidden="true">
              2
            </span>
            <span>Forward credit alerts in Gmail once to verify DKIM-signed bank confirmations.</span>
          </li>
          <li className="cs-feature-item">
            <span className="cs-feature-num" aria-hidden="true">
              3
            </span>
            <span>Create event galleries, upload watermarked previews, and get paid directly.</span>
          </li>
        </ol>
      </div>

      <div className="cs-brand-footer">
        <span>Zero middleman fees</span>
        <span>Secured by Celebrare</span>
      </div>
    </aside>
  );

  return (
    <main className="cs-page">
      <div className="cs-container">
        {renderTopbar()}

        <div className="cs-shell">
          {renderBrandPanel()}

          <section className="cs-main-panel" aria-label="Studio profile configuration">
            {existingLoading ? (
              <div>
                <h2 className="cs-panel-title">Loading Studio Profile</h2>
                <p className="cs-panel-sub">
                  Checking your saved studio configuration and Gmail forwarding status...
                </p>
              </div>
            ) : existingError && !showNewForm ? (
              <div>
                <h2 className="cs-panel-title" style={{ color: "#991b1b" }}>
                  Saved Studio Not Found
                </h2>
                <div className="cs-alert cs-alert-error" role="alert">
                  {existingError}
                </div>
                <p className="cs-hint">
                  Saved Photographer ID: <code className="cs-mono">{savedId}</code>
                </p>
                <div className="cs-actions-row">
                  <button
                    type="button"
                    className="cs-btn-primary"
                    onClick={() => loadExistingProfile(savedId)}
                  >
                    Retry Loading Studio
                  </button>
                  <button
                    type="button"
                    className="cs-btn-secondary"
                    onClick={startNewStudioFlow}
                  >
                    Register a New Studio
                  </button>
                </div>
              </div>
            ) : result && !showNewForm ? (
              <div>
                <h2 className="cs-panel-title">Studio Profile Connected</h2>
                <p className="cs-panel-sub">
                  Forward bank credit alert emails to your dedicated payment inbox below so guest
                  payments unlock automatically.
                </p>

                <div className="cs-profile-meta">
                  <div className="cs-meta-box">
                    <span className="cs-meta-label">Studio / Name</span>
                    <span className="cs-meta-value">{result.name}</span>
                  </div>
                  <div className="cs-meta-box">
                    <span className="cs-meta-label">UPI ID</span>
                    <span className="cs-meta-value cs-mono">{result.upiId}</span>
                  </div>
                  <div className="cs-meta-box">
                    <span className="cs-meta-label">Photographer ID</span>
                    <span className="cs-meta-value cs-mono">{result.photographerId}</span>
                  </div>
                </div>

                <div className="cs-field" style={{ marginBlockEnd: 8 }}>
                  <span className="cs-label">Payment Inbox Email</span>
                </div>
                <div className="cs-inbox-box">
                  <span className="cs-mono" style={{ fontWeight: 600 }}>
                    {result.inboxEmail}
                  </span>
                  <div className="cs-copy-wrap">
                    <button
                      type="button"
                      className="cs-copy-btn"
                      data-copied={copied ? "true" : undefined}
                      onClick={copy}
                    >
                      {copied ? "Copied ✓" : "Copy Email"}
                    </button>
                    <span className="cs-copy-status" role="status">
                      {copied ? "Copied" : ""}
                    </span>
                  </div>
                </div>

                <h3 style={{ margin: "0 0 8px", fontSize: "0.96rem", color: "#0f172a" }}>
                  Gmail Forwarding Setup (One-Time)
                </h3>
                <ol className="cs-steps">
                  <li>
                    Open Gmail → Settings → <strong>Forwarding and POP/IMAP</strong>.
                  </li>
                  <li>
                    Add <code className="cs-mono">{result.inboxEmail}</code> as a forwarding
                    address.
                  </li>
                  <li>
                    Create a filter: <strong>From</strong> = your bank&apos;s alert email →{" "}
                    <strong>Forward it to</strong> this inbox.
                  </li>
                </ol>

                {!confirmation ? (
                  <div className="cs-alert cs-alert-warning" role="status">
                    <strong>Gmail Forwarding Status: Not verified yet.</strong>
                    <div style={{ marginTop: 4 }}>
                      After adding the forwarding address in Gmail, the verification code or link
                      will appear here automatically.
                    </div>
                  </div>
                ) : (
                  <div className="cs-alert cs-alert-success" role="status">
                    <strong>✓ Gmail Forwarding Verified / Confirmation Received</strong>
                    {confirmation.code && (
                      <div style={{ marginTop: 8 }}>
                        <span>Confirmation code: </span>
                        <code className="cs-mono" style={{ fontWeight: 700 }}>
                          {confirmation.code}
                        </code>
                        <div className="cs-copy-wrap" style={{ marginLeft: 10 }}>
                          <button
                            type="button"
                            className="cs-copy-btn"
                            data-copied={codeCopied ? "true" : undefined}
                            onClick={copyCode}
                          >
                            {codeCopied ? "Copied ✓" : "Copy Code"}
                          </button>
                          <span className="cs-copy-status" role="status">
                            {codeCopied ? "Copied" : ""}
                          </span>
                        </div>
                      </div>
                    )}
                    {confirmation.link && (
                      <div style={{ marginTop: 8 }}>
                        <a
                          href={confirmation.link}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ color: "#166534", fontWeight: 700 }}
                        >
                          Verify Gmail Forwarding Link →
                        </a>
                      </div>
                    )}
                  </div>
                )}

                <div className="cs-actions-row">
                  <Link className="cs-btn-primary" to="/photographer/dashboard">
                    Open Existing Dashboard →
                  </Link>
                  <button
                    type="button"
                    className="cs-btn-secondary"
                    onClick={startNewStudioFlow}
                  >
                    Register a New Studio
                  </button>
                </div>
              </div>
            ) : (
              <div>
                <h2 className="cs-panel-title">Studio Details</h2>
                <p className="cs-panel-sub">
                  Enter your studio information to generate your dedicated Celebrare UPI inbox.
                </p>

                {result && (
                  <div className="cs-alert cs-alert-warning">
                    You already have a connected studio (<code className="cs-mono">{result.inboxEmail}</code>).
                    Creating another studio generates a new forwarding inbox that must also be
                    configured in Gmail.
                    <div style={{ marginTop: 10 }}>
                      <button
                        type="button"
                        className="cs-btn-secondary"
                        onClick={() => setShowNewForm(false)}
                      >
                        ← Back to Existing Studio
                      </button>
                    </div>
                  </div>
                )}

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    submit(false);
                  }}
                >
                  <div className="cs-field">
                    <label className="cs-label" htmlFor={nameInputId}>
                      Studio / Photographer Name <span aria-hidden="true">*</span>
                    </label>
                    <input
                      id={nameInputId}
                      className="cs-input"
                      name="name"
                      type="text"
                      placeholder="e.g. Celebrare Photography"
                      value={form.name}
                      onChange={onChange}
                      required
                    />
                  </div>

                  <div className="cs-field">
                    <label className="cs-label" htmlFor={upiInputId}>
                      UPI ID <span aria-hidden="true">*</span>
                    </label>
                    <input
                      id={upiInputId}
                      className="cs-input"
                      name="upiId"
                      type="text"
                      placeholder="e.g. studio@slice or name@okhdfc"
                      value={form.upiId}
                      onChange={onChange}
                      required
                    />
                  </div>

                  <div className="cs-field">
                    <label className="cs-label" htmlFor={bankSelectId}>
                      Bank
                    </label>
                    <select
                      id={bankSelectId}
                      className="cs-select"
                      name="bank"
                      value={form.bank}
                      onChange={onChange}
                    >
                      {Object.keys(BANKS).map((b) => (
                        <option key={b} value={b}>
                          {b} Bank
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="cs-field">
                    <label className="cs-label" htmlFor={last4InputId}>
                      Account Last 4 Digits (Optional)
                    </label>
                    <input
                      id={last4InputId}
                      className="cs-input"
                      name="accountLast4"
                      type="text"
                      inputMode="numeric"
                      placeholder="e.g. 2345"
                      maxLength={4}
                      value={form.accountLast4}
                      onChange={onChange}
                    />
                    <span className="cs-hint">
                      Used to match bank credit notifications to your exact account.
                    </span>
                  </div>

                  {error && (
                    <div className="cs-alert cs-alert-error" role="alert">
                      <p style={{ margin: 0 }}>{error}</p>
                      {duplicateConflict && (
                        <div className="cs-conflict-actions">
                          <button
                            type="button"
                            className="cs-btn-primary cs-btn-full"
                            onClick={() => navigate("/photographer/dashboard")}
                          >
                            Open Existing Dashboard
                          </button>
                          <button
                            type="button"
                            className="cs-btn-secondary cs-btn-full"
                            disabled={loading}
                            onClick={() => submit(true)}
                          >
                            Confirm &amp; Create Separate Studio
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  <button
                    type="submit"
                    className="cs-btn-primary cs-btn-full"
                    disabled={!form.name.trim() || !form.upiId.trim() || loading}
                  >
                    {loading ? "Setting up studio..." : "Setup Studio"}
                  </button>
                </form>
              </div>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
