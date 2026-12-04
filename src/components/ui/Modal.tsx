import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  /** Footer content (buttons). */
  footer?: ReactNode;
  /** Max width on desktop (500–650 per spec). Default 560. On mobile the modal is a full-height sheet. */
  width?: number;
  /** Replace the default close (X) button in the header, e.g. a "Cancel" / "Done" button. */
  headerLeft?: ReactNode;
  headerRight?: ReactNode;
  /** Close when clicking the backdrop. Default true. */
  closeOnBackdrop?: boolean;
  bodyClassName?: string;
}

/** Desktop: centered card over rgba(0,0,0,.6). Mobile: full-height slide-up sheet. Escape closes. */
export function Modal({ open, onClose, title, children, footer, width = 560, headerLeft, headerRight, closeOnBackdrop = true, bodyClassName }: ModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Let a confirmation dialog on top handle Escape first.
        if (document.querySelector('.modal-backdrop.confirm')) return;
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal" style={{ maxWidth: width }} role="dialog" aria-modal="true">
        <div className="modal-header">
          {headerLeft}
          <div className="modal-title">{title}</div>
          {headerRight ?? (
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              <X size={20} />
            </button>
          )}
        </div>
        <div className={`modal-body ${bodyClassName ?? ''}`}>{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
