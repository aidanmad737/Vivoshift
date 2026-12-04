import { useCallback, useEffect, useRef, type TouchEvent as ReactTouchEvent } from 'react';

// After a drag or a long-press, the browser still fires a click on release. Views check
// clicksSuppressed() in their click handlers so a drop / long-press never also opens Edit.
let suppressUntil = 0;
export function suppressClicks(ms = 350) {
  suppressUntil = Date.now() + ms;
}
export function clicksSuppressed(): boolean {
  return Date.now() < suppressUntil;
}

/**
 * Touch long-press (used for the shift context menu where a block is not draggable).
 * Fires `onLongPress(x, y)` after `ms` without moving more than 10px.
 */
export function useLongPress(onLongPress: (x: number, y: number) => void, enabled: boolean, ms = 500) {
  const timer = useRef<number | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const cb = useRef(onLongPress);
  cb.current = onLongPress;

  const clear = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    origin.current = null;
  }, []);

  useEffect(() => clear, [clear]);

  const onTouchStart = useCallback(
    (e: ReactTouchEvent) => {
      if (!enabled || e.touches.length !== 1) return;
      const t = e.touches[0];
      origin.current = { x: t.clientX, y: t.clientY };
      timer.current = window.setTimeout(() => {
        const o = origin.current;
        clear();
        if (o) {
          suppressClicks(600);
          cb.current(o.x, o.y);
        }
      }, ms);
    },
    [enabled, ms, clear],
  );

  const onTouchMove = useCallback(
    (e: ReactTouchEvent) => {
      const o = origin.current;
      if (!o) return;
      const t = e.touches[0];
      if (Math.hypot(t.clientX - o.x, t.clientY - o.y) > 10) clear();
    },
    [clear],
  );

  return { onTouchStart, onTouchMove, onTouchEnd: clear, onTouchCancel: clear };
}
