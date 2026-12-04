import { Navigate, Route, Routes } from 'react-router-dom';
import { Calendar, Clock, Home, LifeBuoy, MessageCircle, Shuffle, User } from 'lucide-react';
import { AppShell } from '../components/shell/AppShell';
import { EmployeeViewBanner } from '../components/shell/EmployeeViewBanner';
import type { NavItem } from '../components/shell/nav';
import { useBadges } from '../api/queries';
import { EmployeeHome } from './HomePage';
import { MyShiftsPage } from './MyShiftsPage';
import { EmployeeDayDetail } from './DayDetailPage';
import { EmployeeSwapPage } from './SwapPage';
import { EmployeeTimeOffPage } from './TimeOffPage';
import { ChatPage } from '../chat/ChatPage';
import { ProfilePage } from './ProfilePage';

export function EmployeeApp() {
  const badges = useBadges().data;

  const nav: NavItem[] = [
    { to: '/', label: 'Home', icon: Home, end: true },
    { to: '/shifts', label: 'My Shifts', icon: Calendar },
    { to: '/swaps', label: 'Swap', icon: Shuffle, badge: badges?.incomingSwaps },
    { to: '/timeoff', label: 'Time Off', icon: Clock },
    { to: '/chat', label: 'Chat', icon: MessageCircle, badge: badges?.unreadMessages },
    { to: '/profile', label: 'Profile', icon: User },
  ];

  const tabs: NavItem[] = [
    { to: '/', label: 'Home', icon: Home, end: true },
    { to: '/shifts', label: 'Shifts', icon: Calendar },
    { to: '/swaps', label: 'Swap', icon: Shuffle, badge: badges?.incomingSwaps },
    { to: '/timeoff', label: 'Time', icon: Clock },
    { to: '/chat', label: 'Chat', icon: MessageCircle, badge: badges?.unreadMessages },
    { to: '/profile', label: 'Profile', icon: User },
  ];

  const footer = (
    <div className="sh-help-card">
      <div className="sh-help-title">
        <LifeBuoy size={16} />
        Need Help?
      </div>
      Contact your manager for assistance with scheduling and time off requests.
    </div>
  );

  return (
    <AppShell nav={nav} tabs={tabs} sidebarFooter={footer} banner={<EmployeeViewBanner />}>
      <Routes>
        <Route path="/" element={<EmployeeHome />} />
        <Route path="/shifts" element={<MyShiftsPage />} />
        <Route path="/shifts/day/:date" element={<EmployeeDayDetail />} />
        <Route path="/swaps" element={<EmployeeSwapPage />} />
        <Route path="/timeoff" element={<EmployeeTimeOffPage />} />
        <Route path="/chat" element={<ChatPage />} />
        <Route path="/chat/:conversationId" element={<ChatPage />} />
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="/schedule" element={<Navigate to="/shifts" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}
