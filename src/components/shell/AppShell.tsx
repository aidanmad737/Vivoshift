import { useEffect, useRef, type ReactNode } from 'react';
import { useLocation, useMatch } from 'react-router-dom';
import { APP_NAME } from '../../lib/colors';
import { useIsMobile } from '../../lib/useIsMobile';
import { Sidebar } from './Sidebar';
import { MobileTabBar } from './MobileTabBar';
import { NotificationBell } from './NotificationBell';
import { ViewAsSelect } from './ViewAsSelect';
import type { MoreItem, NavItem } from './nav';
import './shell.css';

export interface AppShellProps {
  /** Desktop sidebar items, in order. */
  nav: NavItem[];
  /** Mobile bottom tabs, in order. */
  tabs: NavItem[];
  /** Mobile "More" sheet entries (Manager app). */
  more?: MoreItem[];
  sidebarFooter?: ReactNode;
  /** Shown above the page content on every screen (e.g. the Employee View banner). */
  banner?: ReactNode;
  children: ReactNode;
}

/**
 * Layout for both apps. Desktop: 216px sidebar + main column with the notification bell at top-right.
 * Mobile: top bar (name, View as, bell) + fixed 80px bottom tab bar, hidden while a chat thread is open.
 * The page content scrolls inside `.sh-content` (not the window).
 */
export function AppShell({ nav, tabs, more, sidebarFooter, banner, children }: AppShellProps) {
  const isMobile = useIsMobile();
  const { pathname } = useLocation();
  const inChatThread = !!useMatch('/chat/:conversationId');
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.title = APP_NAME;
  }, []);

  // New screen starts at the top.
  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [pathname]);

  if (isMobile) {
    return (
      <div className="sh-root sh-mobile">
        <header className="sh-mobile-top no-print">
          <div className="sh-brand">{APP_NAME}</div>
          <div className="sh-mobile-top-right">
            <ViewAsSelect compact />
            <NotificationBell />
          </div>
        </header>
        {banner}
        <main className={`sh-content ${inChatThread ? 'sh-no-tabbar' : 'sh-with-tabbar'}`} ref={contentRef}>
          {children}
        </main>
        {!inChatThread && <MobileTabBar tabs={tabs} more={more} />}
      </div>
    );
  }

  return (
    <div className="sh-root">
      <Sidebar items={nav} footer={sidebarFooter} />
      <div className="sh-main">
        <header className="sh-topbar no-print">
          <NotificationBell />
        </header>
        {banner}
        <main className="sh-content" ref={contentRef}>
          {children}
        </main>
      </div>
    </div>
  );
}
