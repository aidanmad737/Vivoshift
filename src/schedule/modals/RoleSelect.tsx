import { Check, ChevronDown } from 'lucide-react';
import { ColorDot, Dropdown } from '../../components/ui/bits';
import type { Role } from '../../../shared/types';
import '../schedule-core.css';

/** Dropdown of roles with color dots. value null = the "none" option (e.g. "No Role" / "All Roles"). */
export function RoleSelect({
  roles,
  value,
  onChange,
  noneLabel,
  compact,
}: {
  roles: Role[];
  value: number | null;
  onChange: (id: number | null) => void;
  noneLabel: string;
  /** Toolbar style (smaller button). */
  compact?: boolean;
}) {
  const current = value != null ? roles.find((r) => r.id === value) ?? null : null;
  return (
    <Dropdown
      width={220}
      trigger={(open, toggle) => (
        <button
          type="button"
          className={`sc-role-select ${compact ? 'compact' : ''} ${open ? 'open' : ''}`}
          onClick={toggle}
          aria-haspopup="listbox"
          aria-expanded={open}
        >
          {current ? <ColorDot color={current.color} /> : null}
          <span className="sc-role-select-label">{current ? current.name : noneLabel}</span>
          <ChevronDown size={16} />
        </button>
      )}
    >
      {(close) => (
        <div className="sc-role-menu" role="listbox">
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              onChange(null);
              close();
            }}
          >
            <span className="sc-role-menu-check">{value == null && <Check size={14} />}</span>
            {noneLabel}
          </button>
          {roles.map((r) => (
            <button
              key={r.id}
              type="button"
              className="menu-item"
              onClick={() => {
                onChange(r.id);
                close();
              }}
            >
              <span className="sc-role-menu-check">{value === r.id && <Check size={14} />}</span>
              <ColorDot color={r.color} />
              {r.name}
            </button>
          ))}
        </div>
      )}
    </Dropdown>
  );
}
