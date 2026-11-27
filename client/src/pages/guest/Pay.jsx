import { useCallback, useEffect, useState } from "react";
import { useParams, useLocation, useNavigate } from "react-router-dom";
import { QRCodeSVG } from "qrcode.react";
import usePaymentStatus from "../../hooks/usePaymentStatus.js";
import CountdownTimer from "../../components/CountdownTimer.jsx";

export default function Pay() {
  const { id } = useParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const { status, data, error, refresh } = usePaymentStatus(id);
  const info = data ? { ...(state || {}), ...data } : state;
  const [countdownEnded, setCountdownEnded] = useState(false);

  useEffect(() => {
    if (info?.expiresAt) {
      setCountdownEnded(new Date(info.expiresAt).getTime() <= Date.now());
    }
  }, [info?.expiresAt]);

  const handleExpire = useCallback(() => {
    setCountdownEnded(true);
    refresh();
  }, [refresh]);

  if (error) return <p style={{ padding: 20, color: "red" }}>{error}</p>;
  if (!info) return <p style={{ padding: 20 }}>Loading...</p>;

  return (
    <div style={{ maxWidth: 420, margin: "0 auto", padding: 20, textAlign: "center" }}>
      <h2>Pay ₹{Number(info.amount).toFixed(2)}</h2>

      {status === "pending" && !countdownEnded && (
        <>
          <p>QR scan karo aur <b>exact amount</b> pay karo</p>
          {info.upiLink ? (
            <QRCodeSVG value={info.upiLink} size={220} />
          ) : (
            <p>QR sirf request banane ke baad dikhta hai. Gallery se dobara try karo.</p>
          )}
          <p>Time left:</p>
          <CountdownTimer expiresAt={info.expiresAt} onExpire={handleExpire} />
          <p>Payment ka wait ho raha hai...</p>
        </>
      )}

      {status === "pending" && countdownEnded && (
        <p>Expiry check ho rahi hai...</p>
      )}

      {status === "paid" && (
        <>
          <h2 style={{ color: "green" }}>✅ Payment successful</h2>
          <button
            style={{ padding: "12px 24px", fontSize: 16 }}
            onClick={() => navigate(`/download/${id}`)}
          >
            Photos dekho
          </button>
        </>
      )}

      {status === "expired" && (
        <>
          <h2 style={{ color: "red" }}>⏰ Request expired</h2>
          <p>5 minute nikal gaye. Naya request banao.</p>
          <button onClick={() => navigate(-1)}>Wapas jao</button>
        </>
      )}

      {status === "late_paid" && (
        <>
          <h2 style={{ color: "orange" }}>⚠️ Payment der se aaya</h2>
          <p>Payment 5 minute ke baad mila. Photographer se sampark karo, wo manually check karenge.</p>
        </>
      )}
    </div>
  );
}
