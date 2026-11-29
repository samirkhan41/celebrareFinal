import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import api from "../../api/axios.js";

const BANKS = {
  HDFC: ["hdfcbank.net"],
  SBI: ["sbi.co.in"],
  ICICI: ["icicibank.com"],
  SLICE: ["slice.bank.in"]
};

export default function Setup() {
  const [form, setForm] = useState({ name: "", upiId: "", bank: "HDFC", accountLast4: "" });
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmation, setConfirmation] = useState(null);
  const [codeCopied, setCodeCopied] = useState(false);

  const onChange = (e) => setForm({ ...form, [e.target.name]: e.target.value });

  const submit = async () => {
    try {
      setLoading(true);
      setError("");
      setConfirmation(null);
      const res = await api.post("/api/photographers", {
        name: form.name,
        upiId: form.upiId,
        bankDomains: BANKS[form.bank],
        accountLast4: form.accountLast4 || undefined,
      });
      localStorage.setItem("photographerId", res.data.photographerId);
      setResult(res.data);
    } catch (err) {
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

  const input = { display: "block", width: "100%", padding: 10, marginBottom: 12, boxSizing: "border-box" };

  if (result) {
    return (
      <div style={{ maxWidth: 520, margin: "0 auto", padding: 20 }}>
        <h2>✅ Setup ho gaya, {result.name}</h2>

        <p>Aapka payment inbox email:</p>
        <div style={{ background: "#f3f3f3", padding: 12, borderRadius: 8, fontFamily: "monospace" }}>
          {result.inboxEmail}
        </div>
        <button onClick={copy} style={{ marginTop: 8 }}>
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
          <b>Gmail Forwarding Confirmation</b>
          {!confirmation ? (
            <p style={{ margin: "8px 0 0", fontSize: 14, color: "#666" }}>
              Gmail forwarding address add karne ke baad confirmation code/link yahan automatically dikhega...
            </p>
          ) : (
            <div style={{ marginTop: 8 }}>
              {confirmation.code && (
                <div style={{ marginBottom: 10 }}>
                  <div>Confirmation code: <code>{confirmation.code}</code></div>
                  <button onClick={copyCode} style={{ marginTop: 6 }}>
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

        <p style={{ fontSize: 13, color: "#666" }}>
          Photographer ID: <code>{result.photographerId}</code> (event banane mein kaam aayegi)
        </p>

        <div style={{ marginTop: 16 }}>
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
            Event Dashboard kholo →
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 420, margin: "0 auto", padding: 20 }}>
      <h2>Photographer Setup</h2>

      <input style={input} name="name" placeholder="Studio / naam" value={form.name} onChange={onChange} />
      <input style={input} name="upiId" placeholder="UPI ID (jaise ram@okhdfc)" value={form.upiId} onChange={onChange} />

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

      {error && <p style={{ color: "red" }}>{error}</p>}

      <button
        onClick={submit}
        disabled={!form.name || !form.upiId || loading}
        style={{ padding: "12px 24px", fontSize: 16 }}
      >
        {loading ? "Please wait..." : "Setup karo"}
      </button>
    </div>
  );
}
