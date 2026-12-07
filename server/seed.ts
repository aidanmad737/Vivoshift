// `npm run db:seed` (alias `npm run db:seed:demo`): truncate every table and load the Demo Bistro data.
// Everything is made up: a fictional restaurant, 11 fictional people (2 managers, 9 employees), emails
// on the reserved .test domain. There are no passwords; you "log in" with the View as switcher.
// Local weeks and times use SEED_TZ, or this machine's timezone when it is not set.
import { asc } from 'drizzle-orm';
import { getDb } from './db/client.js';
import { people } from './db/schema.js';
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

  // Demo logins (no passwords: pick the person in the app's View as switcher, or put the id in
  // VIVOSHIFT_PERSON_ID for the MCP server).
  const everyone = await getDb().select().from(people).orderBy(asc(people.name));
  const manager = everyone.find((p) => p.name === 'Alex Rivera') ?? everyone.find((p) => p.isManager);
  const employee = everyone.find((p) => p.name === 'Sam Patel') ?? everyone.find((p) => !p.isManager);
  console.log('\nDemo logins (choose in View as):');
  if (manager) console.log(`  manager:  ${manager.name.padEnd(16)} ${manager.id}`);
  if (employee) console.log(`  employee: ${employee.name.padEnd(16)} ${employee.id}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Seed failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
