import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { Role } from '../../../shared/types';
import { pillStyle, roleTagStyle } from '../../lib/colors';

/** Role pill: role color + '33' background, 1px role border, 12px semibold. */
export function RoleTag({ role, label, onClick }: { role: Pick<Role, 'name' | 'color'>; label?: string; onClick?: () => void }) {
  return (
    <span className="role-tag" style={{ ...roleTagStyle(role.color), cursor: onClick ? 'pointer' : undefined }} onClick={onClick}>
      {label ?? role.name}
    </span>
  );
}

export function RoleTags({ roleIds, rolesById }: { roleIds: number[]; rolesById: Map<number, Role> }) {
  const list = roleIds.map((id) => rolesById.get(id)).filter((r): r is Role => !!r);
  if (!list.length) return null;
  return (
    <span className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
      {list.map((r) => (
        <RoleTag key={r.id} role={r} />
      ))}
    </span>
  );
}

export function ColorDot({ color, size = 10 }: { color: string; size?: number }) {
  return <span className="dot" style={{ background: color, width: size, height: size }} />;
}

/** Status pill: color+'20' background, colored 14px icon and text. */
export function StatusPill({ color, label, icon: Icon }: { color: string; label: string; icon?: LucideIcon }) {
  return (
    <span className="status-pill" style={pillStyle(color)}>
      {Icon && <Icon size={14} />}
      {label}
    </span>
  );
}

/** Red count badge; hidden at 0; '99+' above 99. */
export function CountBadge({ count, color }: { count: number | undefined; color?: 'red' | 'blue' }) {
  if (!count) return null;
  return <span className={`count-badge ${color === 'blue' ? 'blue' : ''}`}>{count > 99 ? '99+' : count}</span>;
}

export function EmptyState({ icon: Icon, title, subtitle, action }: { icon?: LucideIcon; title: string; subtitle?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      {Icon && <Icon size={40} color="#9CA3AF" />}
      <div className="empty-title">{title}</div>
      {subtitle && <div className="empty-sub">{subtitle}</div>}
      {action && <div style={{ marginTop: 8 }}>{action}</div>}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="tablist">
      {options.map((o) => (
        <button key={o.value} className={o.value === value ? 'active' : ''} onClick={() => onChange(o.value)} role="tab" aria-selected={o.value === value}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Spinner() {
  return (
    <div className="center-fill">
      <div className="spinner" />
    </div>
  );
}

export function Avatar({ name, size = 40, children }: { name?: string | null; size?: number; children?: ReactNode }) {
  const parts = (name ?? '?').trim().split(/\s+/);
  const ini = ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.36 }}>
      {children ?? ini}
    </span>
  );
}

/** Calls onOutside when a pointerdown happens outside ref. */
export function useClickOutside(ref: RefObject<HTMLElement | null>, onOutside: () => void, active = true) {
  useEffect(() => {
    if (!active) return;
    const h = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOutside();
    };
    document.addEventListener('pointerdown', h);
    return () => document.removeEventListener('pointerdown', h);
  }, [ref, onOutside, active]);
}

/** Simple anchored dropdown. `trigger` renders the button; children render menu items (use .menu-item). */
export function Dropdown({ trigger, children, align = 'left', width }: { trigger: (open: boolean, toggle: () => void) => ReactNode; children: (close: () => void) => ReactNode; align?: 'left' | 'right'; width?: number }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useClickOutside(ref, () => setOpen(false), open);
  return (
    <div ref={ref} style={{ position: 'relative', display: 'inline-block' }}>
      {trigger(open, () => setOpen((o) => !o))}
      {open && (
        <div className="menu" style={{ top: 'calc(100% + 4px)', [align]: 0, minWidth: width }}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

/** Day-of-week chips (Mon→Sun order). value = selected dayOfWeek numbers (0=Sun). */
export function DayChips({ value, onChange, shortcuts }: { value: number[]; onChange: (v: number[]) => void; shortcuts?: boolean }) {
  const order = [1, 2, 3, 4, 5, 6, 0];
  const labels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const toggle = (d: number) => onChange(value.includes(d) ? value.filter((x) => x !== d) : [...value, d]);
  return (
    <div className="col" style={{ gap: 8 }}>
      {shortcuts && (
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <button type="button" className="chip" onClick={() => onChange([0, 1, 2, 3, 4, 5, 6])}>All Days</button>
          <button type="button" className="chip" onClick={() => onChange([1, 2, 3, 4, 5])}>Weekdays</button>
          <button type="button" className="chip" onClick={() => onChange([0, 6])}>Weekends</button>
        </div>
      )}
      <div className="row" style={{ flexWrap: 'wrap' }}>
        {order.map((d) => (
          <button type="button" key={d} className={`chip ${value.includes(d) ? 'active' : ''}`} onClick={() => toggle(d)}>
            {labels[d]}
          </button>
        ))}
      </div>
    </div>
  );
}
