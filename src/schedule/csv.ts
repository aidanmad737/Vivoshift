// Export CSV: schedule-YYYY-MM-DD.csv (Monday's date) for the selected week.
import { dateKey, fmtTime, hoursCompact, shiftEnd, shiftStart, type Dayjs } from '../lib/time';
import type { Person, Role, Shift } from '../../shared/types';
import { shiftsInWeek } from './print';

/** RFC 4180 quoting; also neutralises spreadsheet formula injection (=, +, @ prefixes). */
export function csvField(v: string | number | null | undefined): string {
  let s = v == null ? '' : String(v);
  if (/^[=+@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function buildScheduleCsv(
  monday: Dayjs,
  shifts: Shift[],
  peopleById: Map<string, Person>,
  rolesById: Map<number, Role>,
): string {
  const nameOf = (id: string) => peopleById.get(id)?.name ?? 'Former member';
  const rows = shiftsInWeek(shifts, monday).sort(
    (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime() || nameOf(a.personId).localeCompare(nameOf(b.personId)),
  );
  const lines = [['Employee', 'Date', 'Start', 'End', 'Hours', 'Role', 'Description'].map(csvField).join(',')];
  for (const s of rows) {
    const start = shiftStart(s);
    lines.push(
      [
        nameOf(s.personId),
        dateKey(start),
        fmtTime(start),
        fmtTime(shiftEnd(s)),
        hoursCompact(s.durationHours),
        s.roleId != null ? rolesById.get(s.roleId)?.name ?? '' : '',
        s.description ?? '',
      ]
        .map(csvField)
        .join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}

export function downloadScheduleCsv(
  monday: Dayjs,
  shifts: Shift[],
  peopleById: Map<string, Person>,
  rolesById: Map<number, Role>,
): void {
  const csv = buildScheduleCsv(monday, shifts, peopleById, rolesById);
  // BOM so Excel opens UTF-8 names correctly.
  const blob = new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `schedule-${dateKey(monday)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
