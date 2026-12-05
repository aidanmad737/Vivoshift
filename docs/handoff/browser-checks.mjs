// Browser checks for branch fix/qa-followups (zones 1-5 of docs/HANDOFF.md). 40 checks; ~3 minutes.
// Playwright is NOT a project dependency. Run from a scratch folder outside the repo:
//   npm i playwright@1 && npx playwright install chromium   (once)
//   copy this file into that folder (imports resolve from the script's own folder), then
//   node browser-checks.mjs ./shots   (with `npm run dev` running in the repo)
// It RESETS the demo data first (POST /api/org/reset), then adds its own test shifts in the weeks of
// 2026-12-14, 12-21 and 12-28. Screenshots go to the folder given as the first argument.
// Set PW_CHANNEL=msedge to use the installed Edge instead of Playwright's Chromium.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = 'http://localhost:5173';
const API = 'http://localhost:8787/api';
const TZ = 'America/Denver';
const OUT = process.argv[2] ?? './shots';
mkdirSync(OUT, { recursive: true });
// Reset the demo data first (ids may change), then find the demo manager and employee by name.
let MGR = (await (await fetch(API + '/people')).json()).find((p) => p.name === 'Alex Rivera').id;
{
  const r = await fetch(API + '/org/reset', { method: 'POST', headers: { 'X-Person-Id': MGR, 'X-Timezone': TZ } });
  if (!r.ok) throw new Error(`reset failed ${r.status} ${await r.text()}`);
}
const seeded = await (await fetch(API + '/people')).json();
MGR = seeded.find((p) => p.name === 'Alex Rivera').id;
const EMP = seeded.find((p) => p.name === 'Sam Patel').id;

async function api(method, path, body, who = MGR) {
  const r = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Person-Id': who, 'X-Timezone': TZ },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  let j;
  try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
const results = [];
function check(name, ok, info = '') {
  results.push({ name, ok, info });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? ' -- ' + info : ''}`);
}
const local = (date, hh, mm = 0) => `${date}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00-07:00`;
async function shiftsBetween(from, to) {
  const r = await api('GET', `/shifts?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  return Array.isArray(r.body) ? r.body : r.body.shifts ?? [];
}
async function create(list) {
  const r = await api('POST', '/shifts', { shifts: list, overrideConflicts: true, silent: true });
  if (r.status >= 300) throw new Error(`create failed ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const people = (await api('GET', '/people')).body;
const roles = (await api('GET', '/roles')).body;
const sam = people.find((p) => p.id === EMP);
const others = people.filter((p) => p.id !== EMP && p.id !== MGR);
const samRoles = roles.filter((r) => sam.roleIds.includes(r.id) && r.tasks.length >= 2);
const roleA = samRoles[0] ?? roles.find((r) => r.tasks.length >= 2);
const roleB = roles.find((r) => r.id !== roleA.id && r.tasks.length !== roleA.tasks.length) ?? roles.find((r) => r.id !== roleA.id);
console.log(`Sam=${sam.name} roleA=${roleA.name}(${roleA.tasks.length}) roleB=${roleB.name}(${roleB.tasks.length})`);

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
async function newPage(viewport = { width: 1280, height: 900 }, who = MGR, extra = {}) {
  const ctx = await browser.newContext({ viewport, timezoneId: TZ, ...extra });
  await ctx.addInitScript(([id]) => {
    if (!localStorage.getItem('__init')) {
      localStorage.setItem('vivoshift_current_person', id);
      localStorage.setItem('__init', '1');
    }
  }, [who]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message));
  return page;
}
async function weekly(page, week) {
  await page.goto(`${BASE}/schedule?week=${week}`);
  await page.getByRole('tab', { name: 'Weekly', exact: true }).click();
  await page.waitForSelector('.sv-week-col');
  await sleep(800);
}
const modalCancelCount = (page) => page.locator('.modal').last().getByRole('button', { name: 'Cancel', exact: true }).count();

// ---------------- Zone 1: Auto Schedule shows skipped-assignment conflicts ----------------
try {
  const page = await newPage();
  const W = '2026-12-14';
  await page.goto(`${BASE}/schedule?week=${W}`);
  await page.getByRole('button', { name: /Auto Schedule/ }).click();
  const previewReq = page.waitForRequest((r) => r.url().includes('/scheduler/preview'));
  const previewRes = page.waitForResponse((r) => r.url().includes('/scheduler/preview'));
  await page.getByRole('button', { name: /Generate Preview/ }).click();
  const req = await previewReq;
  const preview = await (await previewRes).json();
  console.log(`  preview: ${preview.assignments.length} assignments, body ${req.postData()}`);
  const a0 = preview.assignments[0];
  // Meanwhile, the first previewed person gets an overlapping shift.
  const start = new Date(new Date(a0.startTime).getTime() + 3600_000).toISOString();
  await create([{ personId: a0.personId, startTime: start, durationHours: 1 }]);
  await page.screenshot({ path: `${OUT}/z1-preview.png` });
  const commitRes = page.waitForResponse((r) => r.url().includes('/scheduler/commit'));
  await page.getByRole('button', { name: /Confirm & Create Shifts/ }).click();
  const commit = await (await commitRes).json();
  check('z1 commit succeeds with one skipped', commit.created?.length === preview.assignments.length - 1, `created ${commit.created?.length} of ${preview.assignments.length}`);
  await page.waitForSelector('text=Scheduling Conflicts');
  const card = page.locator('.sc-float-card', { hasText: 'Scheduling Conflicts' });
  const text = await card.innerText();
  check('z1 conflicts card lists the skipped assignment', text.includes(`${a0.personName} already has a shift at this time`), text.split('\n').slice(0, 4).join(' | '));
  await page.screenshot({ path: `${OUT}/z1-conflicts-card.png` });
  await page.context().close();
} catch (e) { check('z1 ran', false, e.message); }

// ---------------- Zone 2 + 5: Edit role change, Ctrl+Z restores ticks; Edit modal has one Cancel ----------------
const W2 = '2026-12-21';
let samShiftId;
try {
  const created = await create([{ personId: EMP, startTime: local(W2, 9), durationHours: 4, roleId: roleA.id }]);
  const all = await shiftsBetween(local(W2, 0), local('2026-12-22', 0));
  samShiftId = all.find((s) => s.personId === EMP && s.roleId === roleA.id).id;
  for (const i of [0, 1]) {
    const r = await api('PATCH', `/shifts/${samShiftId}/tasks`, { index: i, done: true }, EMP);
    if (r.status !== 200) throw new Error(`tick ${i}: ${r.status} ${JSON.stringify(r.body)}`);
  }
  const before = (await shiftsBetween(local(W2, 0), local('2026-12-22', 0))).find((s) => s.id === samShiftId);
  console.log(`  ticks before: ${JSON.stringify(before.tasksDone)}`);

  const page = await newPage();
  await weekly(page, W2);
  await page.locator('.sv-week-col').nth(0).locator('.sv-block', { hasText: sam.name.split(' ')[0] }).first().click();
  await page.waitForSelector('.modal:has-text("Edit Shift")');
  check('z5 Edit modal: exactly one Cancel (header)', (await modalCancelCount(page)) === 1);
  await page.locator('.modal .sc-role-select').click();
  await page.locator('.sc-role-menu').getByRole('button', { name: roleB.name, exact: true }).click();
  await page.screenshot({ path: `${OUT}/z2-edit-modal.png` });
  await page.getByRole('button', { name: 'Update Shift' }).click();
  await page.waitForSelector('.modal:has-text("Edit Shift")', { state: 'detached' });
  await sleep(500);
  let s = (await shiftsBetween(local(W2, 0), local('2026-12-22', 0))).find((x) => x.id === samShiftId);
  check('z2 role change resets ticks', s.roleId === roleB.id && s.tasksDone.every((x) => !x), JSON.stringify(s.tasksDone));
  await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press('Control+z');
  await sleep(1500);
  s = (await shiftsBetween(local(W2, 0), local('2026-12-22', 0))).find((x) => x.id === samShiftId);
  check('z2 Ctrl+Z restores role and ticks', s.roleId === roleA.id && JSON.stringify(s.tasksDone) === JSON.stringify(before.tasksDone), `${s.roleId} ${JSON.stringify(s.tasksDone)}`);
  await page.context().close();
} catch (e) { check('z2 ran', false, e.message); }

// ---------------- Zone 3.1: Weekly drag tints ----------------
try {
  // Sam: Mon 09-13 (the shift above) and Mon 15-17. Dragging the 09-13 block (4h):
  //   Mon 12 -> 12-16 overlaps 15-17 (no blue); Mon 17 -> 17-21 fine (blue); Tue 12 fine (blue); Mon 15 occupied (no blue).
  await create([{ personId: EMP, startTime: local(W2, 15), durationHours: 2 }]);
  const page = await newPage();
  await weekly(page, W2);
  const block = page.locator('.sv-week-col').nth(0).locator('.sv-block', { hasText: '9' }).filter({ hasText: sam.name.split(' ')[0] }).first();
  const bb = await block.boundingBox();
  const cell = (day, h) => page.locator('.sv-week-col').nth(day).locator('.sv-hour').nth(h);
  await page.mouse.move(bb.x + bb.width / 2, bb.y + 10);
  await page.mouse.down();
  await sleep(400);
  const target = await cell(1, 12).boundingBox();
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(bb.x + bb.width / 2 + ((target.x + 20 - bb.x - bb.width / 2) * i) / 12, bb.y + 10 + ((target.y + 10 - bb.y - 10) * i) / 12);
    await sleep(30);
  }
  await sleep(300);
  const cls = async (d, h) => (await cell(d, h).getAttribute('class')) ?? '';
  const blueCount = await page.locator('.sv-hour.tint-blue').count();
  check('z3.1 many cells tinted blue while dragging', blueCount > 50, `${blueCount} blue cells`);
  check('z3.1 Mon 12 (would overlap Mon 15-17) not blue', !(await cls(0, 12)).includes('tint-blue'), await cls(0, 12));
  check('z3.1 Mon 15 (occupied) not blue', !(await cls(0, 15)).includes('tint-blue'));
  check('z3.1 Mon 17 blue', (await cls(0, 17)).includes('tint-blue'));
  check('z3.1 Tue 12 (hovered, valid) blue + outlined', (await cls(1, 12)).includes('tint-blue') && (await cls(1, 12)).includes('drop-over'), await cls(1, 12));
  await page.screenshot({ path: `${OUT}/z3-drag-tints.png` });
  // Hover an invalid cell: outline only, no blue.
  const inv = await cell(0, 13).boundingBox();
  await page.mouse.move(inv.x + 20, inv.y + 10, { steps: 6 });
  await sleep(300);
  const c13 = await cls(0, 13);
  check('z3.1 hovered invalid cell (Mon 13) outlined, not blue', c13.includes('drop-over') && !c13.includes('tint-blue'), c13);
  await page.screenshot({ path: `${OUT}/z3-drag-invalid-hover.png` });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await sleep(500);
  const after = (await shiftsBetween(local(W2, 0), local('2026-12-22', 0))).find((x) => x.id === samShiftId);
  check('z3.1 Escape cancels the drag (shift unchanged)', after.startTime === new Date(local(W2, 9)).toISOString(), after.startTime);
  await page.context().close();
} catch (e) { check('z3.1 ran', false, e.message); }

// ---------------- Zone 3.2: Daily paste on a shift block (click and keyboard) ----------------
try {
  const x = others[0];
  await create([
    { personId: x.id, startTime: local('2026-12-23', 10), durationHours: 3 },
    { personId: x.id, startTime: local('2026-12-24', 10), durationHours: 3 },
  ]);
  const page = await newPage();
  await page.goto(`${BASE}/schedule?week=${W2}`);
  await page.getByRole('tab', { name: 'Daily', exact: true }).click();
  await page.waitForSelector('.sv-daycard');
  await sleep(800);
  const cards = page.locator('.sv-daycard');
  const samBlock = cards.nth(0).locator('.sv-block', { hasText: sam.name.split(' ')[0] }).first();
  await samBlock.hover();
  await samBlock.locator('.sv-copy').click();
  await page.waitForSelector('text=Shift Copied!');
  const countSam = async (d) => (await shiftsBetween(local(d, 0), local(d, 23, 59))).filter((s) => s.personId === EMP).length;
  const wedBefore = await countSam('2026-12-23');
  await cards.nth(2).locator('.sv-block').first().click();
  await sleep(1200);
  check('z3.2 click on a block pastes (no Edit modal)', (await page.locator('.modal:has-text("Edit Shift")').count()) === 0 && (await countSam('2026-12-23')) === wedBefore + 1, `wed sam ${wedBefore} -> ${await countSam('2026-12-23')}`);
  await page.screenshot({ path: `${OUT}/z3-daily-paste.png` });
  const thuBefore = await countSam('2026-12-24');
  await cards.nth(3).locator('.sv-block', { hasText: x.name.split(' ')[0] }).first().focus();
  await page.keyboard.press('Enter');
  await sleep(1200);
  check('z3.2 Enter on a block pastes too', (await page.locator('.modal:has-text("Edit Shift")').count()) === 0 && (await countSam('2026-12-24')) === thuBefore + 1, `thu sam ${thuBefore} -> ${await countSam('2026-12-24')}`);
  await page.keyboard.press('Escape');
  await sleep(300);
  check('z3.2 Esc clears the clipboard', (await page.locator('text=Shift Copied!').count()) === 0);
  await cards.nth(3).locator('.sv-block', { hasText: x.name.split(' ')[0] }).first().click();
  await page.waitForSelector('.modal:has-text("Edit Shift")');
  check('z3.2 without clipboard, a block opens Edit', true);
  await page.locator('.modal .modal-close-btn').click();
  await page.waitForSelector('.modal', { state: 'detached' });
  check('z5 header Cancel closes Edit', true);
  await page.context().close();
} catch (e) { check('z3.2 ran', false, e.message); }

// ---------------- Zone 3.3: crowded Weekly day, "+N more" ----------------
const W3 = '2026-12-28';
try {
  const p = others.slice(0, 8);
  await create([
    { personId: p[0].id, startTime: local(W3, 8), durationHours: 8 }, // long
    { personId: p[1].id, startTime: local(W3, 9), durationHours: 1 },
    { personId: p[2].id, startTime: local(W3, 9, 30), durationHours: 1 },
    { personId: p[3].id, startTime: local(W3, 10), durationHours: 1 },
    { personId: p[4].id, startTime: local(W3, 10, 30), durationHours: 1 },
    { personId: p[5].id, startTime: local(W3, 11), durationHours: 4 }, // merged pair
    { personId: p[6].id, startTime: local(W3, 11), durationHours: 4 },
    { personId: p[7].id, startTime: local(W3, 9), durationHours: 0.5 },
  ]);
  const page = await newPage();
  await weekly(page, W3);
  const col = page.locator('.sv-week-col').nth(0);
  const more = col.locator('.sv-more');
  check('z3.3 crowded day shows a "+N more" badge', (await more.count()) >= 1, await more.first().innerText().catch(() => ''));
  const mb = await more.first().boundingBox();
  const blocks = await col.locator('.sv-block').all();
  let overlap = 0;
  for (const b of blocks) {
    const r = await b.boundingBox();
    if (r && mb && r.x < mb.x + mb.width && r.x + r.width > mb.x && r.y < mb.y + mb.height && r.y + r.height > mb.y) overlap++;
  }
  check('z3.3 badge covers no block', overlap === 0, `${blocks.length} blocks, ${overlap} overlapped`);
  const texts = await col.locator('.sv-block').allInnerTexts();
  check('z3.3 long and merged blocks stay visible', texts.some((t) => t.includes(p[0].name.split(' ')[0])) && texts.some((t) => /2 employees/i.test(t)), texts.map((t) => t.split('\n')[0]).join(', '));
  await col.scrollIntoViewIfNeeded();
  await page.locator('.sv-week').evaluate((el) => (el.scrollTop = 7 * 56));
  await sleep(200);
  await page.screenshot({ path: `${OUT}/z3-crowded-weekly.png` });
  await more.first().click();
  await page.waitForSelector('.modal:has-text("Select Shift")');
  await page.screenshot({ path: `${OUT}/z3-select-shift.png` });
  await page.context().close();
} catch (e) { check('z3.3 ran', false, e.message); }

// ---------------- Zone 3.4: mobile schedule at 375px ----------------
try {
  const page = await newPage({ width: 375, height: 812 }, MGR, { isMobile: true, hasTouch: true });
  await page.goto(`${BASE}/schedule?week=${W3}`);
  await page.waitForSelector('.sv-daycard');
  await sleep(800);
  const overflowX = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check('z3.4 mobile schedule has no horizontal overflow', !overflowX);
  await page.screenshot({ path: `${OUT}/z3-mobile-schedule.png` });
  await page.context().close();
} catch (e) { check('z3.4 ran', false, e.message); }

// ---------------- Zone 4 + 5: manager pages and modals, desktop and mobile ----------------
await api('POST', '/roles', { name: 'Assistant Kitchen Manager and Overnight Inventory Lead', color: '#F59E0B', tasks: ['Count stock'] });
for (const [label, viewport, extra] of [
  ['desktop', { width: 1280, height: 900 }, {}],
  ['mobile', { width: 375, height: 812 }, { isMobile: true, hasTouch: true }],
]) {
  try {
    const page = await newPage(viewport, MGR, extra);
    for (const path of ['/swaps', '/timeoff']) {
      await page.goto(BASE + path);
      await page.waitForSelector('text=/Denied Requests \\(/');
      const body = await page.locator('.page').first().innerText();
      const approved = path === '/swaps' ? /Approved Requests \(\d+\)/ : /Upcoming Approved Time Off \(\d+\)/;
      check(`z4 ${label} ${path}: Approved and Denied sections both shown`, approved.test(body) && /Denied Requests \(\d+\)/.test(body));
      await page.screenshot({ path: `${OUT}/z4-${label}${path.replace('/', '-')}.png`, fullPage: true });
    }
    await page.goto(BASE + '/roles');
    await page.waitForSelector('text=Cashier');
    await page.screenshot({ path: `${OUT}/z4-${label}-roles.png`, fullPage: true });
    const card = page.locator('text=Assistant Kitchen Manager').first();
    check(`z4 ${label} long role name visible on Roles`, await card.isVisible());
    await page.locator('.page button.btn-primary').first().click();
    await page.waitForSelector('.modal');
    check(`z5 ${label} Role modal: one Cancel`, (await modalCancelCount(page)) === 1);
    await page.locator('.modal-footer .btn-primary').click();
    await sleep(400);
    const toastText = await page.locator('.toast, [class*=toast]').allInnerTexts();
    check(`z4 ${label} Role modal validation also toasts`, toastText.join(' ').includes('Role name is required'), toastText.join(' | ').slice(0, 120));
    await page.screenshot({ path: `${OUT}/z4-${label}-role-modal-validation.png` });
    await page.locator('.modal .modal-close-btn').click();

    await page.goto(BASE + '/people');
    await page.waitForSelector(`[aria-label="Options for ${sam.name}"]`);
    await page.locator(`[aria-label="Options for ${sam.name}"]`).click();
    await page.locator('.menu-item', { hasText: 'Roles' }).click();
    await page.waitForSelector('.modal');
    const rolesModal = page.locator('.modal').last();
    check(`z5 ${label} Manage Roles: header Done, no footer`, (await rolesModal.locator('.modal-close-btn').innerText()) === 'Done' && (await rolesModal.locator('.modal-footer').count()) === 0);
    await rolesModal.locator('.modal-close-btn').click();
    await page.locator(`[aria-label="Options for ${sam.name}"]`).click();
    await page.locator('.menu-item', { hasText: 'Unavailability' }).click();
    await page.waitForSelector('.modal');
    const unav = page.locator('.modal').last();
    check(`z5 ${label} Unavailability: header Done, no footer`, (await unav.locator('.modal-close-btn').innerText()) === 'Done' && (await unav.locator('.modal-footer').count()) === 0);
    await page.screenshot({ path: `${OUT}/z5-${label}-unavailability.png` });
    await unav.locator('.modal-close-btn').click();
    await page.getByRole('button', { name: /Add Person/ }).first().click();
    await page.waitForSelector('.modal');
    check(`z5 ${label} Add Person: one Cancel`, (await modalCancelCount(page)) === 1);
    await page.screenshot({ path: `${OUT}/z5-${label}-person-modal.png` });
    await page.keyboard.press('Escape');
    await page.waitForSelector('.modal', { state: 'detached' });
    check(`z5 ${label} Escape closes a modal`, true);

    if (label === 'desktop') {
      const btn = page.getByRole('button', { name: /Employee View/ }).first();
      const bg = await btn.evaluate((el) => getComputedStyle(el).backgroundColor);
      check('z4 sidebar Employee View button background #EFF6FF', bg === 'rgb(239, 246, 255)', bg);
      await page.screenshot({ path: `${OUT}/z4-desktop-sidebar.png` });
    }
    await page.context().close();
  } catch (e) { check(`z4/z5 ${label} ran`, false, e.message); }
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
