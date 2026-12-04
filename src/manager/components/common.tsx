import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';

/** "Label: value" row used on request cards. Renders nothing when value is empty. */
export function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === undefined || children === '') return null;
  return (
    <div className="mg-row">
      <b>{label}</b>
      {children}
    </div>
  );
}

/** Invalidate several query-key prefixes at once. */
export function useInvalidate() {
  const qc = useQueryClient();
  return (...keys: (readonly unknown[])[]) => Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey })));
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 'HH:MM' -> minutes since midnight */
export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}
