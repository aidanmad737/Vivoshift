// `npm run db:seed`: truncate every table and load the Demo Bistro data.
// Local weeks and times use SEED_TZ, or this machine's timezone when it is not set.
import { getDb } from './db/client.js';
import { defaultSeedTz, runSeed } from './seed/data.js';

async function main() {
  const tz = defaultSeedTz();
  const started = Date.now();
  const s = await runSeed(getDb(), { tz });
  console.log(`Seeded "${s.organization}" in ${Date.now() - started}ms (timezone ${s.tz})`);
  console.log(`  roles: ${s.roles}, people: ${s.people} (${s.managers} managers), preset shifts: ${s.presetShifts}`);
  for (const w of s.weeks) console.log(`  week of ${w.weekOf}: ${w.shifts} shifts, ${w.conflicts.length} scheduling conflicts`);
  console.log(`  total shifts: ${s.shifts}, unavailability: ${s.unavailability}, time off: ${s.timeOff}, swaps: ${s.swaps}`);
  console.log(`  conversations: ${s.conversations} (${s.messages} messages), notifications: ${s.notifications}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Seed failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
