import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { APP_NAME } from '../../lib/colors';
import { CountBadge } from '../ui/bits';
import { ViewAsSelect } from './ViewAsSelect';
import type { NavItem } from './nav';
import './shell.css';

/** Desktop sidebar: brand, View-as, nav items with badges, footer. */
export function Sidebar({ items, footer }: { items: NavItem[]; footer?: ReactNode }) {
  return (
    <aside className="sh-sidebar no-print">
      <div className="sh-brand">{APP_NAME}</div>
      <ViewAsSelect />
      <nav className="sh-nav" aria-label="Main">
        {items.map((it) => {
          const Icon = it.icon;
          return (
            <NavLink key={it.to} to={it.to} end={it.end} className={({ isActive }) => `sh-nav-item ${isActive ? 'active' : ''}`}>
              <Icon size={20} />
              <span className="sh-nav-label">{it.label}</span>
              <CountBadge count={it.badge} />
            </NavLink>
          );
        })}
      </nav>
      {footer && <div className="sh-sidebar-footer">{footer}</div>}
    </aside>
  );
}
