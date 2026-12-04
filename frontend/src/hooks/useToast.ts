import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Hook unificado de feedback toast com temporizador limpo ao desmontar.
 */
export function useToast(defaultDurationMs = 3500) {
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback(
    (msg: string, durationMs = defaultDurationMs) => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
      setToastMessage(msg);
      timerRef.current = setTimeout(() => {
        setToastMessage(null);
        timerRef.current = null;
      }, durationMs);
    },
    [defaultDurationMs]
  );

  const clearToast = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setToastMessage(null);
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  return { toastMessage, showToast, clearToast, setToastMessage };
}
