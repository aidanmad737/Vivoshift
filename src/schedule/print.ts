// Print Schedule: a print-optimized one-week view rendered into a hidden iframe.
import { APP_NAME } from '../lib/colors';
import { dateKey, dayjs, fmtTime, hours1, shiftEnd, shiftStart, weekDays, type Dayjs } from '../lib/time';
import type { Person, Shift } from '../../shared/types';

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Shifts whose start falls in [monday, monday + 7 days) local time. */
export function shiftsInWeek(shifts: Shift[], monday: Dayjs): Shift[] {
  const from = monday.valueOf();
  const to = monday.add(7, 'day').valueOf();
  return shifts.filter((s) => {
    const t = new Date(s.startTime).getTime();
    return t >= from && t < to;
  });
}

export interface PrintArgs {
  orgName: string;
  weekStart: Dayjs;
  shifts: Shift[]; // may include shifts outside the week; filtered here
  peopleById: Map<string, Person>;
}

export function buildPrintHtml({ orgName, weekStart, shifts, peopleById }: PrintArgs): string {
  const days = weekDays(weekStart);
  const dayIndex = new Map(days.map((d, i) => [dateKey(d), i]));
  const week = shiftsInWeek(shifts, weekStart).sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());

  // personId -> 7 day buckets
  const byPerson = new Map<string, Shift[][]>();
  for (const s of week) {
    const idx = dayIndex.get(dateKey(shiftStart(s)));
    if (idx == null) continue;
    const row = byPerson.get(s.personId) ?? Array.from({ length: 7 }, () => [] as Shift[]);
    row[idx].push(s);
    byPerson.set(s.personId, row);
  }
  const nameOf = (id: string) => peopleById.get(id)?.name ?? 'Former member';
  const personIds = [...byPerson.keys()].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));

  const range = `${weekStart.format('ddd, MMM D')} - ${weekStart.add(6, 'day').format('ddd, MMM D')}`;
  const generated = dayjs().format('MMM D, YYYY h:mm A');

  const head = days.map((d) => `<th>${escapeHtml(d.format('ddd, MMM D'))}</th>`).join('');
  const rows = personIds
    .map((pid) => {
      const cells = (byPerson.get(pid) ?? [])
        .map((list) => {
          if (!list.length) return '<td class="empty">-</td>';
          const inner = list
            .map(
              (s) =>
                `<div class="shift"><div class="time">${escapeHtml(`${fmtTime(shiftStart(s))} - ${fmtTime(shiftEnd(s))}`)}</div>` +
                `<div class="hrs">${hours1(s.durationHours)} hrs</div>` +
                (s.description ? `<div class="desc">${escapeHtml(s.description)}</div>` : '') +
                '</div>',
            )
            .join('');
          return `<td>${inner}</td>`;
        })
        .join('');
      return `<tr><td class="name">${escapeHtml(nameOf(pid))}</td>${cells}</tr>`;
    })
    .join('');

  // Summary: THIS WEEK ONLY.
  const summary = personIds
    .map((pid) => {
      const list = (byPerson.get(pid) ?? []).flat();
      const hrs = list.reduce((sum, s) => sum + s.durationHours, 0);
      return `<div class="sum-item"><strong>${escapeHtml(nameOf(pid))}:</strong> ${list.length} shift${list.length === 1 ? '' : 's'}, ${hours1(hrs)} hrs</div>`;
    })
    .join('');

  const body = personIds.length
    ? `<table><thead><tr><th class="name">Employee</th>${head}</tr></thead><tbody>${rows}</tbody></table>
       <h2>Summary</h2><div class="summary">${summary}</div>`
    : '<p class="none">No shifts scheduled this week.</p>';

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${escapeHtml(`${orgName} - ${range}`)}</title>
<style>
  @page { size: portrait; margin: 0.5in; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 10px; color: #111827; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #111827; padding-bottom: 6px; margin-bottom: 10px; }
  h1 { font-size: 16px; margin: 0 0 2px; }
  .range { font-size: 12px; font-weight: 600; }
  .generated { color: #6B7280; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th, td { border: 1px solid #9CA3AF; padding: 4px; vertical-align: top; text-align: left; word-wrap: break-word; }
  th { background: #F3F4F6; font-weight: 700; }
  th.name, td.name { width: 14%; font-weight: 600; }
  td.empty { color: #9CA3AF; text-align: center; vertical-align: middle; }
  tr { page-break-inside: avoid; }
  .shift + .shift { margin-top: 4px; padding-top: 4px; border-top: 1px dashed #D1D5DB; }
  .time { font-weight: 600; }
  .hrs { color: #374151; }
  .desc { font-style: italic; color: #4B5563; }
  h2 { font-size: 12px; margin: 14px 0 6px; }
  .summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px 12px; }
  .none { font-size: 12px; color: #6B7280; }
  footer { margin-top: 16px; padding-top: 6px; border-top: 1px solid #D1D5DB; text-align: center; color: #6B7280; }
</style></head>
<body>
  <header>
    <div><h1>${escapeHtml(orgName)}</h1><div class="range">${escapeHtml(range)}</div></div>
    <div class="generated">Generated: ${escapeHtml(generated)}</div>
  </header>
  ${body}
  <footer>Generated by ${escapeHtml(APP_NAME)}</footer>
</body></html>`;
}

/** Render into a hidden iframe and open the browser print dialog. */
export function printSchedule(args: PrintArgs): void {
  const html = buildPrintHtml(args);
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.title = 'Print schedule';
  Object.assign(iframe.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0', opacity: '0' });
  document.body.appendChild(iframe);
  const win = iframe.contentWindow;
  const doc = iframe.contentDocument ?? win?.document;
  if (!win || !doc) {
    iframe.remove();
    throw new Error('Could not open the print view.');
  }
  doc.open();
  doc.write(html);
  doc.close();
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    iframe.remove();
  };
  win.addEventListener('afterprint', () => setTimeout(remove, 100));
  setTimeout(() => {
    win.focus();
    win.print();
    // Fallback cleanup for browsers without afterprint.
    setTimeout(remove, 60_000);
  }, 250);
}
