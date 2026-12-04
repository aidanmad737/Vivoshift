import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, ChevronDown, Shield, User } from 'lucide-react';
import { useCurrentPerson } from '../../lib/currentPerson';
import { useClickOutside } from '../ui/bits';
import { shortName } from '../../lib/time';
import type { Person } from '../../../shared/types';
import './shell.css';

/**
 * "View as" switcher: managers first (shield icon), then employees A–Z.
 * Picking someone makes them the current user and returns to Home.
 */
export function ViewAsSelect({ compact = false }: { compact?: boolean }) {
  const { people, me, setPersonId } = useCurrentPerson();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useClickOutside(ref, () => setOpen(false), open);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const managers = people.filter((p) => p.isManager);
  const employees = people.filter((p) => !p.isManager);

  const pick = (p: Person) => {
    setOpen(false);
    if (p.id === me?.id) return;
    setPersonId(p.id);
    navigate('/');
  };

  const item = (p: Person) => {
    const selected = p.id === me?.id;
    return (
      <button
        key={p.id}
        type="button"
        role="option"
        aria-selected={selected}
        className={`sh-viewas-item ${selected ? 'selected' : ''}`}
        onClick={() => pick(p)}
      >
        {p.isManager ? <Shield size={16} color={selected ? '#2563EB' : '#6B7280'} /> : <span className="sh-viewas-spacer" />}
        <span className="sh-viewas-name">{p.name}</span>
        {selected && <Check size={16} />}
      </button>
    );
  };

  return (
    <div ref={ref} className={`sh-viewas ${compact ? 'compact' : ''}`}>
      {!compact && <div className="sh-viewas-label">View as</div>}
      <button
        type="button"
        className="sh-viewas-btn"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={me ? `Viewing as ${me.name}` : 'View as'}
      >
        {me?.isManager ? <Shield size={16} color="#2563EB" /> : <User size={16} color="#6B7280" />}
        <span className="sh-viewas-name">{me ? (compact ? shortName(me.name) : me.name) : 'Select person'}</span>
        <ChevronDown size={16} color="#6B7280" />
      </button>
      {open && (
        <div className="sh-viewas-menu" role="listbox" aria-label="View as">
          {managers.length > 0 && <div className="sh-viewas-group">Managers</div>}
          {managers.map(item)}
          {employees.length > 0 && <div className="sh-viewas-group">Employees</div>}
          {employees.map(item)}
        </div>
      )}
    </div>
  );
}
