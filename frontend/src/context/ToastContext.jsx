import { createContext, useCallback, useContext, useRef, useState } from 'react';

const ToastContext = createContext(null);

export function ToastProvider({ children }) {
  const [toast, setToast] = useState(null);
  const timerRef = useRef(null);

  const showToast = useCallback((message, tone = 'default') => {
    clearTimeout(timerRef.current);
    setToast({ message, tone, key: Date.now() });
    timerRef.current = setTimeout(() => setToast(null), 2600);
  }, []);

  // Accepts an Error OR a plain message string — callers pass both.
  const showError = useCallback(
    (err) => showToast((typeof err === 'string' ? err : err?.message) || 'خطایی رخ داد.', 'error'),
    [showToast]
  );

  return (
    <ToastContext.Provider value={{ showToast, showError }}>
      {children}
      {toast && (
        <div className={`dc-toast dc-toast--${toast.tone}`} role="status">
          {toast.message}
        </div>
      )}
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}
