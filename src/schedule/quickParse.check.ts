// Self-check for the Grid quick-entry parser. Run: npx tsx src/schedule/quickParse.check.ts
import { parseQuickEntry, QUICK_ENTRY_ERROR } from './quickParse';

let failures = 0;

function ok(input: string, startHour: number, endHour: number) {
  const r = parseQuickEntry(input);
  const want = { startMinute: startHour * 60, durationHours: endHour > startHour ? endHour - startHour : endHour + 24 - startHour };
  if ('error' in r || r.startMinute !== want.startMinute || r.durationHours !== want.durationHours) {
    failures++;
    console.error(`FAIL ${JSON.stringify(input)}: got ${JSON.stringify(r)}, want ${JSON.stringify(want)}`);
  } else {
    console.log(`ok   ${input.padEnd(10)} -> start ${startHour}:00, ${want.durationHours}h`);
  }
}

function bad(input: string) {
  const r = parseQuickEntry(input);
  if (!('error' in r) || r.error !== QUICK_ENTRY_ERROR) {
    failures++;
    console.error(`FAIL ${JSON.stringify(input)}: expected the format error, got ${JSON.stringify(r)}`);
  } else {
    console.log(`ok   ${JSON.stringify(input).padEnd(10)} -> error`);
  }
}

// Spec examples
ok('9-5', 9, 17);
ok('1-5', 13, 17);
ok('8-12', 8, 12);
ok('6-10', 18, 22);
ok('14-18', 14, 18);
ok('6a-10p', 6, 22);
ok('10p-6a', 22, 6); // overnight, 8h
ok('6a-10', 6, 10);
ok('10p-2', 22, 2); // overnight, 4h
ok('10-6a', 22, 6); // overnight, 8h
ok('9am-5pm', 9, 17);

// Extra coverage
ok('9AM-5PM', 9, 17);
ok(' 9 - 5 ', 9, 17);
ok('12p-6p', 12, 18);
ok('12a-8a', 0, 8);
ok('9-5p', 9, 17);
ok('11a-1', 11, 13);
ok('7-12', 19, 24);
ok('22-6', 22, 6);
ok('12-5', 12, 17);

// Invalid
bad('');
bad('abc');
bad('9');
bad('9:30-5');
bad('0-8');
bad('9-17');
bad('13a-5p');
bad('25-3');
bad('9-5-1');
bad('14-30');

const durationCheck = parseQuickEntry('10p-6a');
if ('error' in durationCheck || durationCheck.durationHours !== 8) {
  failures++;
  console.error('FAIL 10p-6a should be 8 hours');
}

if (failures) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nAll quick-entry checks passed.');
