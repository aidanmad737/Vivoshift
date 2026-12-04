import type { SwapStatus } from '../../../shared/types';

/** Employee-facing swap status labels and colors (spec 7.4). */
export const SWAP_STATUS_META: Record<SwapStatus, { label: string; color: string }> = {
  employee_pending: { label: 'Waiting on coworker', color: '#2563EB' },
  pending: { label: 'Waiting on manager', color: '#F59E0B' },
  approved: { label: 'Approved', color: '#10B981' },
  denied: { label: 'Denied', color: '#EF4444' },
};
