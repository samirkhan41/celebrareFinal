import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import api from "../../api/axios.js";

const BANKS = {
  SLICE: ["slice.bank.in"],
  HDFC: ["hdfcbank.net"],
  SBI: ["sbi.co.in"],
  ICICI: ["icicibank.com"],
};

export default function Setup() {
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

  const input = {
    display: "block",
    width: "100%",
    padding: 10,
    marginBottom: 12,
    boxSizing: "border-box",
    font: "inherit",
    fontSize: "max(1rem, 1em)",
  };

  if (existingLoading) {
    return (
      <div style={{ maxWidth: 520, margin: "0 auto", padding: 20 }}>
        <h2>Photographer Setup</h2>
        <p>Loading existing studio profile...</p>
      </div>
    );
  }

  if (existingError && !showNewForm) {
    return (
      <div style={{ maxWidth: 520, margin: "0 auto", padding: 20 }}>
        <h2>Saved Studio Not Found</h2>
        <p style={{ color: "#991b1b" }}>{existingError}</p>
        <p style={{ fontSize: 13, color: "#666" }}>
          Saved ID: <code>{savedId}</code>
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 16 }}>
          <button type="button" onClick={() => loadExistingProfile(savedId)} style={{ padding: "10px 16px" }}>
            Retry Loading Studio
          </button>
          <button type="button" onClick={startNewStudioFlow} style={{ padding: "10px 16px" }}>
            Register a New Studio
          </button>
        </div>
      </div>
    );
  }

  if (result && !showNewForm) {
    return (
      <div style={{ maxWidth: 520, margin: "0 auto", padding: 20 }}>
        <h2>✅ Studio Profile Connected: {result.name}</h2>

        <p style={{ marginBottom: 4 }}>
          <b>UPI ID:</b> <code>{result.upiId}</code>
        </p>
        <p style={{ marginTop: 0, fontSize: 13, color: "#666" }}>
          Photographer ID: <code>{result.photographerId}</code>
        </p>

        <p>Aapka payment inbox email:</p>
        <div style={{ background: "#f3f3f3", padding: 12, borderRadius: 8, fontFamily: "monospace" }}>
          {result.inboxEmail}
        </div>
        <button type="button" onClick={copy} style={{ marginTop: 8 }}>
          {copied ? "Copied ✓" : "Copy email"}
        </button>

        <h3 style={{ marginTop: 24 }}>Gmail mein ye ek baar karo</h3>
        <ol>
          <li>Gmail → Settings → <b>Forwarding and POP/IMAP</b></li>
          <li>Upar wala inbox email <b>forwarding address</b> mein add karo</li>
          <li>Filter banao: <b>From</b> = aapke bank ka alert email</li>
          <li>Filter action: <b>Forward it to</b> = upar wala inbox email</li>
        </ol>

        <div style={{ marginTop: 16, padding: 12, border: "1px solid #ddd", borderRadius: 8 }}>
          <b>Gmail Forwarding Status</b>
          {!confirmation ? (
            <p style={{ margin: "8px 0 0", fontSize: 14, color: "#92400e" }}>
              ⚠ Not verified yet. Gmail forwarding address add karne ke baad confirmation code/link yahan automatically dikhega...
            </p>
          ) : (
            <div style={{ marginTop: 8 }}>
              <div style={{ color: "#166534", fontWeight: 600, marginBottom: 6 }}>
                ✓ Gmail forwarding verified / confirmation received
              </div>
              {confirmation.code && (
                <div style={{ marginBottom: 10 }}>
                  <div>Confirmation code: <code>{confirmation.code}</code></div>
                  <button type="button" onClick={copyCode} style={{ marginTop: 6 }}>
                    {codeCopied ? "Code copied ✓" : "Copy code"}
                  </button>
                </div>
              )}
              {confirmation.link && (
                <div>
                  <a href={confirmation.link} target="_blank" rel="noopener noreferrer">
                    Gmail forwarding verify karo →
                  </a>
                </div>
              )}
            </div>
          )}
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: 20 }}>
          <Link
            to="/photographer/dashboard"
            style={{
              display: "inline-block",
              padding: "10px 16px",
              background: "#18181b",
              color: "#fff",
              borderRadius: 8,
              textDecoration: "none",
              fontWeight: 600,
            }}
          >
            Open Existing Dashboard →
          </Link>

          <button
            type="button"
            onClick={startNewStudioFlow}
            style={{
              padding: "10px 16px",
              background: "#f4f4f5",
              color: "#18181b",
              border: "1px solid #d4d4d8",
              borderRadius: 8,
              cursor: "pointer",
              fontWeight: 600,
            }}
          >
            Register a New Studio
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 420, margin: "0 auto", padding: 20 }}>
      <h2>Photographer Setup</h2>
      {result && (
        <div
          style={{
            background: "#fffbeb",
            border: "1px solid #fde68a",
            color: "#92400e",
            padding: 12,
            borderRadius: 8,
            marginBottom: 14,
            fontSize: 14,
          }}
        >
          You already have a connected studio (<code>{result.inboxEmail}</code>). Creating a new
          studio will generate a new forwarding email that must also be set up in Gmail.
          <div style={{ marginTop: 8 }}>
            <button type="button" onClick={() => setShowNewForm(false)}>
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
        <input
          style={input}
          name="name"
          placeholder="Studio / naam"
          value={form.name}
          onChange={onChange}
          required
        />
        <input
          style={input}
          name="upiId"
          placeholder="UPI ID (jaise ram@okhdfc)"
          value={form.upiId}
          onChange={onChange}
          required
        />

        <select style={input} name="bank" value={form.bank} onChange={onChange}>
          {Object.keys(BANKS).map((b) => (
            <option key={b} value={b}>{b} Bank</option>
          ))}
        </select>

        <input
          style={input}
          name="accountLast4"
          placeholder="Account ke last 4 digit (optional)"
          maxLength={4}
          value={form.accountLast4}
          onChange={onChange}
        />

        {error && (
          <div style={{ color: "#991b1b", marginBottom: 12 }} role="alert">
            <p style={{ margin: "0 0 8px" }}>{error}</p>
            {duplicateConflict && (
              <button
                type="button"
                disabled={loading}
                onClick={() => submit(true)}
                style={{ padding: "8px 12px", fontSize: 14 }}
              >
                Confirm &amp; Create Separate Studio
              </button>
            )}
          </div>
        )}

        <button
          type="submit"
          disabled={!form.name.trim() || !form.upiId.trim() || loading}
          style={{ padding: "12px 24px", fontSize: 16 }}
        >
          {loading ? "Please wait..." : "Setup karo"}
        </button>
      </form>
    </div>
  );
}
