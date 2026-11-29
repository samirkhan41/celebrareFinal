
import { useCallback, useEffect, useRef, useState } from "react";
import api from "../api/axios.js";

export default function usePaymentStatus(paymentRequestId) {
  const [status, setStatus] = useState("pending");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  const timerRef = useRef(null);
  const mountedRef = useRef(false);

  const fetchStatus = useCallback(
    async (retryDelayMs = 3000) => {
     if (!paymentRequestId || !mountedRef.current) return null;

      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }

      try {
        const res = await api.get(
          `/api/payments/${paymentRequestId}/status`
        );

        if (!mountedRef.current) return null;

        setData(res.data);
        setStatus(res.data.status);
        setError("");

        if (res.data.status === "pending") {
          timerRef.current = setTimeout(
            () => fetchStatus(3000),
            retryDelayMs
          );
        }

        return res.data;
      } catch (err) {
        if (!mountedRef.current) return null;

        const code = err.response?.status;

        if (code === 400 || code === 404) {
          setError(
            err.response?.data?.error || "Payment request not found"
          );
          return null;
        }

        timerRef.current = setTimeout(
          () => fetchStatus(3000),
          3000
        );

        return null;
      }
    },
    [paymentRequestId]
  );

  useEffect(() => {
    mountedRef.current = true;

    setData(null);
    setStatus("pending");
    setError("");

    fetchStatus(3000);

    return () => {
      mountedRef.current = false;

      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [fetchStatus]);

  const refresh = useCallback(
    () => fetchStatus(500),
    [fetchStatus]
  );

  return {
    status,
    data,
    error,
    refresh,
  };
}
