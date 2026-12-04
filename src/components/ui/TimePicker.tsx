/**
 * Hour (1–12) / minute (5-min steps) / AM-PM picker. value & onChange use 'HH:MM' 24h strings.
 * Note: '00:00' displays as 12:00 AM (callers decide whether that means start-of-day or midnight end).
 */
export function TimePicker({ value, onChange, minuteStep = 5, ariaLabel }: { value: string; onChange: (v: string) => void; minuteStep?: number; ariaLabel?: string }) {
  const [h24, m] = value.split(':').map(Number);
  const isPm = h24 >= 12;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const set = (hh12: number, mm: number, pm: boolean) => {
    let h = hh12 % 12;
    if (pm) h += 12;
    onChange(`${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`);
  };
  const minutes: number[] = [];
  for (let i = 0; i < 60; i += minuteStep) minutes.push(i);
  if (!minutes.includes(m)) minutes.push(m);
  minutes.sort((a, b) => a - b);
  return (
    <div className="row" style={{ gap: 6 }} aria-label={ariaLabel}>
      <select className="select" style={{ width: 76 }} value={h12} onChange={(e) => set(Number(e.target.value), m, isPm)} aria-label="Hour">
        {Array.from({ length: 12 }, (_, i) => i + 1).map((h) => (
          <option key={h} value={h}>{h}</option>
        ))}
      </select>
      <span>:</span>
      <select className="select" style={{ width: 76 }} value={m} onChange={(e) => set(h12, Number(e.target.value), isPm)} aria-label="Minute">
        {minutes.map((mm) => (
          <option key={mm} value={mm}>{String(mm).padStart(2, '0')}</option>
        ))}
      </select>
      <select className="select" style={{ width: 80 }} value={isPm ? 'PM' : 'AM'} onChange={(e) => set(h12, m, e.target.value === 'PM')} aria-label="AM/PM">
        <option value="AM">AM</option>
        <option value="PM">PM</option>
      </select>
    </div>
  );
}
