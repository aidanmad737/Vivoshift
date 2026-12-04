import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { MoreHorizontal } from 'lucide-react';
import { CountBadge } from '../ui/bits';
import type { MoreItem, NavItem } from './nav';
import './shell.css';

function isPathActive(pathname: string, to: string) {
  return pathname === to || pathname.startsWith(`${to}/`);
}

/** Fixed 80px bottom tab bar (mobile). Optional "More" tab opens a bottom sheet. */
export function MobileTabBar({ tabs, more }: { tabs: NavItem[]; more?: MoreItem[] }) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const moreActive = !!more?.some((m) => m.to && isPathActive(pathname, m.to));

  useEffect(() => setSheetOpen(false), [pathname]);
  useEffect(() => {
    if (!sheetOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSheetOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sheetOpen]);

  return (
    <>
      <nav className="sh-tabbar no-print" aria-label="Main">
        {tabs.map((t) => {
          const Icon = t.icon;
          return (
            <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => `sh-tab ${isActive ? 'active' : ''}`}>
              <span className="sh-tab-icon">
                <Icon size={22} />
                <CountBadge count={t.badge} />
              </span>
              <span>{t.label}</span>
            </NavLink>
          );
        })}
        {more && (
          <button
            type="button"
            className={`sh-tab ${moreActive || sheetOpen ? 'active' : ''}`}
            onClick={() => setSheetOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={sheetOpen}
          >
            <span className="sh-tab-icon">
              <MoreHorizontal size={22} />
            </span>
            <span>More</span>
          </button>
        )}
      </nav>
      {more &&
        sheetOpen &&
        createPortal(
          <div className="sh-sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setSheetOpen(false)}>
            <div className="sh-sheet" role="dialog" aria-modal="true" aria-label="More">
              <div className="sh-sheet-handle" />
              <div className="sh-sheet-title">More</div>
              {more.map((m) => {
                const Icon = m.icon;
                const active = !!m.to && isPathActive(pathname, m.to);
                return (
                  <button
                    key={m.label}
                    type="button"
                    className={`sh-sheet-item ${active ? 'active' : ''} ${m.accent ? 'sh-sheet-item-blue' : ''}`}
                    onClick={() => {
                      setSheetOpen(false);
                      if (m.onClick) m.onClick();
                      else if (m.to) navigate(m.to);
                    }}
                  >
                    <Icon size={22} />
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
