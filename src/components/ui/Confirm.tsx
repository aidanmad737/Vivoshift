import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle } from 'lucide-react';

export interface ConfirmOptions {
  title: string;
  message: ReactNode;
  confirmText?: string; // default 'Confirm'
  cancelText?: string; // default 'Cancel'
  /** Confirm button color. Default '#EF4444' (danger). */
  color?: string;
  /** Show an optional message textarea (e.g. "Message (optional):"). */
  withMessage?: { label?: string; placeholder?: string; maxLength?: number };
}
export interface ConfirmResult {
  confirmed: boolean;
  message: string;
}

type ConfirmFn = (opts: ConfirmOptions) => Promise<ConfirmResult>;
const Ctx = createContext<ConfirmFn | null>(null);

/**
 * Promise-based confirmation modal. Usage:
 *   const confirm = useConfirm();
 *   const { confirmed, message } = await confirm({ title: 'Delete Shift', message: '...', confirmText: 'Delete' });
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOptions & { resolve: (r: ConfirmResult) => void }) | null>(null);
  const [msg, setMsg] = useState('');
  const confirm = useCallback<ConfirmFn>(
    (opts) =>
      new Promise<ConfirmResult>((resolve) => {
        setMsg('');
        setState({ ...opts, resolve });
      }),
    [],
  );
  const close = useCallback(
    (confirmed: boolean) => {
      if (!state) return;
      state.resolve({ confirmed, message: msg.trim() });
      setState(null);
    },
    [state, msg],
  );
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!state) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        closeRef.current(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [state]);

  const color = state?.color ?? '#EF4444';
  return (
    <Ctx.Provider value={confirm}>
      {children}
      {state &&
        createPortal(
          <div className="modal-backdrop confirm" onMouseDown={(e) => e.target === e.currentTarget && close(false)}>
            <div className="modal confirm-modal" role="alertdialog" aria-modal="true">
              <AlertTriangle size={32} color={color} />
              <div className="confirm-title">{state.title}</div>
              <div className="confirm-message">{state.message}</div>
              {state.withMessage && (
                <div style={{ width: '100%', textAlign: 'left' }}>
                  <label className="label">{state.withMessage.label ?? 'Message (optional):'}</label>
                  <textarea
                    className="textarea"
                    rows={3}
                    maxLength={state.withMessage.maxLength ?? 500}
                    placeholder={state.withMessage.placeholder ?? 'Enter a message for the employee...'}
                    value={msg}
                    onChange={(e) => setMsg(e.target.value)}
                  />
                </div>
              )}
              <div className="confirm-buttons">
                <button className="btn btn-grey" onClick={() => close(false)}>
                  {state.cancelText ?? 'Cancel'}
                </button>
                <button className="btn" style={{ background: color, color: '#fff' }} onClick={() => close(true)} autoFocus>
                  {state.confirmText ?? 'Confirm'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </Ctx.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const v = useContext(Ctx);
  if (!v) throw new Error('useConfirm must be used inside ConfirmProvider');
  return v;
}
