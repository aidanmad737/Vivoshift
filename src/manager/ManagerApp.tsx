import { Navigate, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom';
import { Calendar, Clipboard, Clock, Eye, Home, MessageCircle, Settings, Shuffle, Tag, Users } from 'lucide-react';
import { AppShell } from '../components/shell/AppShell';
import type { MoreItem, NavItem } from '../components/shell/nav';
import { useBadges } from '../api/queries';
import { useCurrentPerson } from '../lib/currentPerson';
import { ManagerHome } from './HomePage';
import { SchedulePage } from '../schedule/SchedulePage';
import { PresetPage } from './PresetPage';
import { ChatPage } from '../chat/ChatPage';
import { ManagerSwapsPage } from './SwapsPage';
import { ManagerTimeOffPage } from './TimeOffPage';
import { PeoplePage } from './PeoplePage';
import { RolesPage } from './RolesPage';
import { SettingsPage } from './SettingsPage';

/** Notification links use /shifts?date=YYYY-MM-DD; the Manager app shows that week in the Schedule. */
function ShiftsRedirect() {
  const [params] = useSearchParams();
  const date = params.get('date');
  return <Navigate to={date ? `/schedule?week=${encodeURIComponent(date)}` : '/schedule'} replace />;
}

export function ManagerApp() {
  const badges = useBadges().data;
  const { setEmployeeView } = useCurrentPerson();
  const navigate = useNavigate();

  const enterEmployeeView = () => {
    setEmployeeView(true);
    navigate('/');
  };

  const nav: NavItem[] = [
    { to: '/', label: 'Home', icon: Home, end: true },
    { to: '/schedule', label: 'Schedule', icon: Calendar },
    { to: '/preset', label: 'Preset Schedule', icon: Clipboard },
    { to: '/chat', label: 'Chat', icon: MessageCircle, badge: badges?.unreadMessages },
    { to: '/swaps', label: 'Swap', icon: Shuffle, badge: badges?.pendingSwaps },
    { to: '/timeoff', label: 'Time Off', icon: Clock, badge: badges?.pendingTimeOff },
    { to: '/people', label: 'People', icon: Users },
    { to: '/roles', label: 'Roles', icon: Tag },
    { to: '/settings', label: 'Settings', icon: Settings },
  ];

  const tabs: NavItem[] = [
    { to: '/', label: 'Home', icon: Home, end: true },
    { to: '/schedule', label: 'Shifts', icon: Calendar },
    { to: '/swaps', label: 'Swap', icon: Shuffle, badge: badges?.pendingSwaps },
    { to: '/timeoff', label: 'Time', icon: Clock, badge: badges?.pendingTimeOff },
    { to: '/chat', label: 'Chat', icon: MessageCircle, badge: badges?.unreadMessages },
  ];

  const more: MoreItem[] = [
    { to: '/preset', label: 'Preset Schedule', icon: Clipboard },
    { to: '/people', label: 'People', icon: Users },
    { to: '/roles', label: 'Roles', icon: Tag },
    { to: '/settings', label: 'Settings', icon: Settings },
    { label: 'Employee View', icon: Eye, onClick: enterEmployeeView, accent: true },
  ];

  const footer = (
    <button type="button" className="btn sh-ev-btn" onClick={enterEmployeeView}>
      <Eye size={18} />
      Employee View
    </button>
  );

  return (
    <AppShell nav={nav} tabs={tabs} more={more} sidebarFooter={footer}>
      <Routes>
        <Route path="/" element={<ManagerHome />} />
        <Route path="/schedule" element={<SchedulePage />} />
        <Route path="/preset" element={<PresetPage />} />
        <Route path="/chat" element={<ChatPage />} />
        <Route path="/chat/:conversationId" element={<ChatPage />} />
        <Route path="/swaps" element={<ManagerSwapsPage />} />
        <Route path="/timeoff" element={<ManagerTimeOffPage />} />
        <Route path="/people" element={<PeoplePage />} />
        <Route path="/roles" element={<RolesPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/shifts" element={<ShiftsRedirect />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}
