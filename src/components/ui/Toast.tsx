import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CheckCircle, Info, X } from 'lucide-react';
import { errorMessage } from '../../api/client';

type Kind = 'success' | 'error' | 'info';
interface ToastItem {
  id: number;
  kind: Kind;
  title?: string;
  message: string;
}
interface ToastApi {
  success: (message: string, title?: string) => void;
  error: (messageOrError: unknown, title?: string) => void;
  info: (message: string, title?: string) => void;
}
const Ctx = createContext<ToastApi | null>(null);

/** Global toasts: bottom-right, slide in from the right, auto-hide after 3s. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const remove = useCallback((id: number) => setItems((xs) => xs.filter((t) => t.id !== id)), []);
  const push = useCallback(
    (kind: Kind, message: string, title?: string) => {
      const id = nextId.current++;
      setItems((xs) => [...xs.slice(-3), { id, kind, message, title }]);
      setTimeout(() => remove(id), 3000);
    },
    [remove],
  );
  const api = useMemo<ToastApi>(
    () => ({
      success: (m, t) => push('success', m, t),
      error: (m, t) => push('error', typeof m === 'string' ? m : errorMessage(m), t),
      info: (m, t) => push('info', m, t),
    }),
    [push],
  );
  return (
    <Ctx.Provider value={api}>
      {children}
      {createPortal(
        <div className="toast-stack">
          {items.map((t) => (
            <div key={t.id} className={`toast toast-${t.kind}`} role="status">
              {t.kind === 'success' ? <CheckCircle size={18} /> : t.kind === 'error' ? <AlertCircle size={18} /> : <Info size={18} />}
              <div style={{ flex: 1 }}>
                {t.title && <div className="toast-title">{t.title}</div>}
                <div>{t.message}</div>
              </div>
              <button className="icon-btn" style={{ width: 22, height: 22, color: 'inherit' }} onClick={() => remove(t.id)} aria-label="Dismiss">
                <X size={14} />
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </Ctx.Provider>
  );
}

export function useToast(): ToastApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('useToast must be used inside ToastProvider');
  return v;
}
