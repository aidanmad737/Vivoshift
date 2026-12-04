import type { CSSProperties } from 'react';
import type { Role, Shift } from '../../shared/types';

export const APP_NAME = 'Vivoshift';

/** Employee palette for shifts without a role: [background, border]. */
export const EMPLOYEE_PALETTE: [string, string][] = [
  ['#EBF8FF', '#3182CE'],
  ['#F0FFF4', '#38A169'],
  ['#FFFBEB', '#D69E2E'],
  ['#FAF5FF', '#805AD5'],
  ['#FFF5F5', '#E53E3E'],
  ['#F7FAFC', '#4A5568'],
  ['#EDF2F7', '#2D3748'],
  ['#E6FFFA', '#319795'],
];

/** Stable hash of a person id (mod 8 picks the palette entry). */
export function stableHash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** '#RRGGBB' + alpha (0..1) -> rgba() */
export function withAlpha(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export interface ShiftColors {
  background: string;
  border: string;
  text: string;
}

/** Shift block colors: role color at 20% + role border; otherwise employee palette by person. */
export function shiftColors(shift: Pick<Shift, 'personId' | 'roleId'>, role: Role | undefined | null): ShiftColors {
  if (role) return { background: withAlpha(role.color, 0.2), border: role.color, text: '#1A202C' };
  const [bg, border] = EMPLOYEE_PALETTE[stableHash(shift.personId) % 8];
  return { background: bg, border, text: '#1A202C' };
}

export function shiftBlockStyle(shift: Pick<Shift, 'personId' | 'roleId'>, role: Role | undefined | null): CSSProperties {
  const c = shiftColors(shift, role);
  return { background: c.background, border: `1px solid ${c.border}`, color: c.text };
}

/** Role tag (pill): background role color + '33', 1px role border. */
export function roleTagStyle(color: string): CSSProperties {
  return { background: `${color}33`, borderColor: color };
}

/** Status pill: color + '20' background, colored text. */
export function pillStyle(color: string): CSSProperties {
  return { background: `${color}20`, color };
}

export const ROLE_QUICK_SWATCHES = ['#3B82F6', '#EF4444', '#10B981', '#F59E0B', '#8B5CF6', '#EC4899'];
export const ROLE_PRESET_COLORS = [
  '#3B82F6', '#EF4444', '#10B981', '#F59E0B', '#8B5CF6', '#EC4899', '#06B6D4', '#84CC16',
  '#F97316', '#6366F1', '#14B8A6', '#A855F7', '#E11D48', '#059669', '#DC2626', '#7C3AED',
];
