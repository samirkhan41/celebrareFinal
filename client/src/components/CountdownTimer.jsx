import { useEffect, useRef, useState } from "react";

const getRemainingMs = (expiresAt) => {
  const target = new Date(expiresAt).getTime();
  if (!Number.isFinite(target)) return 0;
  return Math.max(0, target - Date.now());
};

export default function CountdownTimer({ expiresAt, onExpire, className = "" }) {
  const [left, setLeft] = useState(() => getRemainingMs(expiresAt));
  const onExpireRef = useRef(onExpire);
  const expiredFiredRef = useRef(false);

  useEffect(() => {
    onExpireRef.current = onExpire;
  }, [onExpire]);

  useEffect(() => {
    const target = new Date(expiresAt).getTime();
    expiredFiredRef.current = false;

    const sync = () => {
      const remaining = Number.isFinite(target) ? Math.max(0, target - Date.now()) : 0;
      setLeft(remaining);
      if (remaining === 0 && Number.isFinite(target) && !expiredFiredRef.current) {
        expiredFiredRef.current = true;
        onExpireRef.current?.();
      }
      return remaining;
    };

    const initialRemaining = sync();
    if (initialRemaining === 0) return undefined;

    const intervalId = setInterval(sync, 1000);
    const exactTimeoutId = setTimeout(sync, initialRemaining);

    return () => {
      clearInterval(intervalId);
      clearTimeout(exactTimeoutId);
    };
  }, [expiresAt]);

  const min = Math.floor(left / 60000);
  const sec = Math.floor((left % 60000) / 1000);
  const isUrgent = left < 60000;

  return (
    <h2
      className={className || undefined}
      data-urgent={isUrgent ? "true" : "false"}
      style={className ? undefined : { color: isUrgent ? "red" : "black" }}
    >
      {String(min).padStart(2, "0")}:{String(sec).padStart(2, "0")}
    </h2>
  );
}
