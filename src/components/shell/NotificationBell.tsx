import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowRightLeft,
  Bell,
  BellOff,
  CalendarCheck,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  Shuffle,
  UserX,
  type LucideIcon,
} from 'lucide-react';
import { api } from '../../api/client';
import { POLL, qk, useBadges } from '../../api/queries';
import { useCurrentPerson } from '../../lib/currentPerson';
import { useIsMobile } from '../../lib/useIsMobile';
import { relativeTime } from '../../lib/time';
import { CountBadge, useClickOutside } from '../ui/bits';
import { useToast } from '../ui/Toast';
import type { AppNotification, Badges, NotificationType, OkResult } from '../../../shared/types';
import './shell.css';

const TYPE_ICON: Record<NotificationType, { icon: LucideIcon; color: string }> = {
  time_off_requested: { icon: CalendarDays, color: '#2563EB' },
  time_off_decided: { icon: CalendarCheck, color: '#10B981' },
  swap_requested: { icon: Shuffle, color: '#2563EB' },
  swap_accepted: { icon: Shuffle, color: '#F59E0B' },
  swap_declined: { icon: UserX, color: '#EF4444' },
  swap_decided: { icon: ArrowRightLeft, color: '#10B981' },
  schedule_updated: { icon: CalendarClock, color: '#8B5CF6' },
  schedule_posted: { icon: CalendarPlus, color: '#2563EB' },
};

/** The notifications list for the current person (polled every 15s, refetched on focus). */
export function useNotifications() {
  const { effectivePersonId } = useCurrentPerson();
  return useQuery({
    queryKey: [...qk.notifications, effectivePersonId],
    queryFn: () => api.get<AppNotification[]>('/notifications'),
    refetchInterval: POLL.list,
    refetchOnWindowFocus: true,
    enabled: !!effectivePersonId,
  });
}

/** Bell with unread count; opens a 360px panel (full width on mobile). */
export function NotificationBell() {
  const { effectivePersonId } = useCurrentPerson();
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useClickOutside(ref, () => setOpen(false), open);

  const listQ = useNotifications();
  const badgesQ = useBadges();
  const listKey = [...qk.notifications, effectivePersonId];
  const badgesKey = [...qk.badges, effectivePersonId];

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  // Refresh when the panel opens so it is never stale.
  const refetchList = listQ.refetch;
  useEffect(() => {
    if (open) void refetchList();
  }, [open, refetchList]);

  const list = [...(listQ.data ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const unreadInList = list.filter((n) => !n.readAt).length;
  // The list is capped at 50; fall back to the badge count when it may be truncated or not loaded yet.
  const badgeCount = badgesQ.data?.unreadNotifications ?? 0;
  const unread = listQ.data ? (list.length >= 50 ? Math.max(unreadInList, badgeCount) : unreadInList) : badgeCount;

  const setBadgeUnread = (fn: (n: number) => number) => {
    qc.setQueryData<Badges>(badgesKey, (b) => (b ? { ...b, unreadNotifications: Math.max(0, fn(b.unreadNotifications)) } : b));
  };

  const markRead = async (n: AppNotification) => {
    const now = new Date().toISOString();
    qc.setQueryData<AppNotification[]>(listKey, (xs) => xs?.map((x) => (x.id === n.id ? { ...x, readAt: now } : x)));
    setBadgeUnread((c) => c - 1);
    try {
      await api.post<OkResult>(`/notifications/${n.id}/read`);
    } catch (e) {
      toast.error(e);
    } finally {
      void qc.invalidateQueries({ queryKey: qk.notifications });
      void qc.invalidateQueries({ queryKey: qk.badges });
    }
  };

  const markAll = async () => {
    const now = new Date().toISOString();
    qc.setQueryData<AppNotification[]>(listKey, (xs) => xs?.map((x) => (x.readAt ? x : { ...x, readAt: now })));
    setBadgeUnread(() => 0);
    try {
      await api.post<OkResult>('/notifications/read-all');
    } catch (e) {
      toast.error(e);
    } finally {
      void qc.invalidateQueries({ queryKey: qk.notifications });
      void qc.invalidateQueries({ queryKey: qk.badges });
    }
  };

  const onItem = (n: AppNotification) => {
    setOpen(false);
    if (!n.readAt) void markRead(n);
    if (n.link) navigate(n.link);
  };

  return (
    <div ref={ref} className="sh-bell">
      <button
        type="button"
        className={`sh-bell-btn ${open ? 'open' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
      >
        <Bell size={20} />
        <CountBadge count={unread} />
      </button>
      {open && (
        <div className={`sh-bell-panel ${isMobile ? 'mobile' : ''}`} role="dialog" aria-label="Notifications">
          <div className="sh-bell-head">
            <div className="sh-bell-title">Notifications</div>
            <button type="button" className="sh-link-btn" onClick={markAll} disabled={unreadInList === 0 && unread === 0}>
              Mark all as read
            </button>
          </div>
          <div className="sh-bell-list">
            {listQ.isLoading ? (
              <div className="center-fill">
                <div className="spinner" />
              </div>
            ) : listQ.isError && !listQ.data ? (
              <div className="sh-bell-empty">
                <BellOff size={32} color="#9CA3AF" />
                Couldn't load notifications
                <button type="button" className="sh-link-btn" onClick={() => void listQ.refetch()}>
                  Try again
                </button>
              </div>
            ) : list.length === 0 ? (
              <div className="sh-bell-empty">
                <Bell size={32} color="#9CA3AF" />
                You're all caught up
              </div>
            ) : (
              list.map((n) => {
                const meta = TYPE_ICON[n.type] ?? { icon: Bell, color: '#6B7280' };
                const Icon = meta.icon;
                return (
                  <button key={n.id} type="button" className={`sh-notif ${n.readAt ? '' : 'unread'}`} onClick={() => onItem(n)}>
                    <span className="sh-notif-icon" style={{ background: `${meta.color}1A`, color: meta.color }}>
                      <Icon size={18} />
                    </span>
                    <span className="sh-notif-main">
                      <div className="sh-notif-title">{n.title}</div>
                      <div className="sh-notif-body">{n.body}</div>
                      <div className="sh-notif-time">{relativeTime(n.createdAt)}</div>
                    </span>
                    <span className={`sh-notif-dot ${n.readAt ? 'read' : ''}`} aria-label={n.readAt ? undefined : 'Unread'} />
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
