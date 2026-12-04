import type { LucideIcon } from 'lucide-react';

/** A sidebar / tab bar destination. */
export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Red count badge (hidden at 0, "99+" above 99). */
  badge?: number;
  /** Match the path exactly (used for "/"). */
  end?: boolean;
}

/** An entry in the mobile "More" sheet: a route or an action. */
export interface MoreItem {
  label: string;
  icon: LucideIcon;
  to?: string;
  onClick?: () => void;
  /** Render in primary blue (e.g. "Employee View"). */
  accent?: boolean;
}
