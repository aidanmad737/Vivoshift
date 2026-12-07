// Smoke test for server/routes/conversations.ts. Run: npx tsx server/dev/tests/chat.test.ts
import { eq } from 'drizzle-orm';
import { setupTestApp } from '../testApp.js';
import { conversationMembers, conversations, messages, notifications, people } from '../../db/schema.js';
import type { ConversationSummary, Message, MessagesPage, OkResult } from '../../../shared/types.js';

let failures = 0;
let passes = 0;
function check(cond: unknown, label: string, extra?: unknown) {
  if (cond) {
    passes++;
  } else {
    failures++;
    console.error(`FAIL: ${label}`, extra === undefined ? '' : JSON.stringify(extra));
  }
}

async function main() {
  const { call, db } = await setupTestApp();

  const inserted = await db
    .insert(people)
    .values([
      { name: 'Alex Rivera', email: 'alex@demobistro.test', isManager: true },
      { name: 'Bea Chen', email: 'bea@demobistro.test' },
      { name: 'Carl Diaz', email: 'carl@demobistro.test' },
      { name: 'Dana Evans', email: 'dana@demobistro.test' },
      { name: 'Eli Ford', email: 'eli@demobistro.test' },
    ])
    .returning();
  const byName = new Map(inserted.map((p) => [p.name.split(' ')[0], p.id]));
  const alex = byName.get('Alex')!;
  const bea = byName.get('Bea')!;
  const carl = byName.get('Carl')!;
  const dana = byName.get('Dana')!;
  const eli = byName.get('Eli')!;

  // --- no person header
  {
    const r = await call('GET', '/conversations');
    check(r.status === 401, 'list without person -> 401', r);
  }

  // --- direct
  const d1 = await call<ConversationSummary>('POST', '/conversations/direct', { personId: alex, body: { personId: bea } });
  check(d1.status === 200, 'create direct 200', d1);
  check(d1.body.type === 'direct' && d1.body.members.length === 2, 'direct has 2 members', d1.body);
  check(d1.body.name === null && d1.body.adminPersonId === null, 'direct has no name/admin', d1.body);
  check(d1.body.lastMessage === null && d1.body.unreadCount === 0, 'new direct empty', d1.body);
  const d2 = await call<ConversationSummary>('POST', '/conversations/direct', { personId: bea, body: { personId: alex } });
  check(d2.status === 200 && d2.body.id === d1.body.id, 'direct is unique per pair (reverse order)', d2.body);
  const self = await call('POST', '/conversations/direct', { personId: alex, body: { personId: alex } });
  check(self.status === 400, "can't DM yourself", self);
  const ghost = await call('POST', '/conversations/direct', {
    personId: alex,
    body: { personId: '00000000-0000-4000-8000-000000000000' },
  });
  check(ghost.status === 404, 'DM unknown person 404', ghost);
  const dAC = await call<ConversationSummary>('POST', '/conversations/direct', { personId: alex, body: { personId: carl } });
  check(dAC.status === 200 && dAC.body.id !== d1.body.id, 'different pair -> new direct', dAC.body);

  // --- messages + unread
  const m1 = await call<Message>('POST', `/conversations/${d1.body.id}/messages`, {
    personId: alex,
    body: { content: '  Hi Bea!  ' },
  });
  check(m1.status === 201, 'send message 201', m1);
  check(m1.body.content === 'Hi Bea!' && m1.body.senderName === 'Alex Rivera' && m1.body.senderId === alex, 'message trimmed + sender', m1.body);
  const empty = await call('POST', `/conversations/${d1.body.id}/messages`, { personId: alex, body: { content: '   ' } });
  check(empty.status === 400, 'empty message 400', empty);
  const long = await call('POST', `/conversations/${d1.body.id}/messages`, { personId: alex, body: { content: 'x'.repeat(1001) } });
  check(long.status === 400, '1001 chars 400', long);
  const exact = await call('POST', `/conversations/${d1.body.id}/messages`, { personId: bea, body: { content: 'y'.repeat(1000) } });
  check(exact.status === 201, '1000 chars ok', exact);
  const outsider = await call('POST', `/conversations/${d1.body.id}/messages`, { personId: carl, body: { content: 'hey' } });
  check(outsider.status === 403, 'non-member cannot send', outsider);
  const outsiderRead = await call('GET', `/conversations/${d1.body.id}/messages`, { personId: carl });
  check(outsiderRead.status === 403, 'non-member cannot read', outsiderRead);
  const badId = await call('GET', '/conversations/not-a-uuid', { personId: alex });
  check(badId.status === 404, 'bad id 404', badId);

  await call('POST', `/conversations/${d1.body.id}/messages`, { personId: alex, body: { content: 'Second' } });
  await call('POST', `/conversations/${d1.body.id}/messages`, { personId: alex, body: { content: 'Third' } });

  {
    const list = await call<ConversationSummary[]>('GET', '/conversations', { personId: bea });
    const conv = list.body.find((x) => x.id === d1.body.id)!;
    // Bea sent the 1000-char message (which marked her read), then Alex sent 2 more.
    check(conv.unreadCount === 2, 'bea unread = 2', conv);
    check(conv.lastMessage?.content === 'Third' && conv.lastMessage.senderName === 'Alex Rivera', 'last message', conv.lastMessage);
    const alexList = await call<ConversationSummary[]>('GET', '/conversations', { personId: alex });
    const ac = alexList.body.find((x) => x.id === d1.body.id)!;
    check(ac.unreadCount === 0, 'own messages never unread (alex read after sending)', ac);
    check(alexList.body[0].id === d1.body.id, 'list sorted by updatedAt desc', alexList.body.map((x) => x.id));
    check(alexList.body.length === 2, 'alex sees 2 conversations', alexList.body.length);

    const read = await call<OkResult>('POST', `/conversations/${d1.body.id}/read`, { personId: bea });
    check(read.status === 200 && read.body.ok === true, 'mark read', read);
    const after = await call<ConversationSummary>('GET', `/conversations/${d1.body.id}`, { personId: bea });
    check(after.body.unreadCount === 0, 'unread 0 after read', after.body);
  }

  // Chat messages do not create notifications.
  {
    const n = await db.select().from(notifications);
    check(n.length === 0, 'no notifications from chat', n.length);
  }

  // --- pagination: 120 messages with distinct timestamps
  {
    const base = Date.now() - 1_000_000;
    await db.insert(messages).values(
      Array.from({ length: 120 }, (_, i) => ({
        conversationId: dAC.body.id,
        senderId: i % 2 === 0 ? alex : carl,
        content: `msg ${i}`,
        createdAt: new Date(base + i * 1000),
      })),
    );
    const p1 = await call<MessagesPage>('GET', `/conversations/${dAC.body.id}/messages`, { personId: carl });
    check(p1.status === 200 && p1.body.messages.length === 50 && p1.body.hasMore, 'page 1: 50 + hasMore', p1.body.hasMore);
    check(p1.body.messages[0].content === 'msg 70' && p1.body.messages[49].content === 'msg 119', 'page 1 chronological latest', [
      p1.body.messages[0]?.content,
      p1.body.messages[49]?.content,
    ]);
    const p2 = await call<MessagesPage>(
      'GET',
      `/conversations/${dAC.body.id}/messages?before=${encodeURIComponent(p1.body.messages[0].createdAt)}&limit=50`,
      { personId: carl },
    );
    check(p2.body.messages.length === 50 && p2.body.hasMore, 'page 2: 50 + hasMore', p2.body.messages.length);
    check(p2.body.messages[0].content === 'msg 20' && p2.body.messages[49].content === 'msg 69', 'page 2 range', [
      p2.body.messages[0]?.content,
      p2.body.messages[49]?.content,
    ]);
    const p3 = await call<MessagesPage>(
      'GET',
      `/conversations/${dAC.body.id}/messages?before=${encodeURIComponent(p2.body.messages[0].createdAt)}`,
      { personId: carl },
    );
    check(p3.body.messages.length === 20 && !p3.body.hasMore, 'page 3: 20, no more', p3.body.messages.length);
    check(p3.body.messages[0].content === 'msg 0', 'page 3 starts at first', p3.body.messages[0]?.content);
    const afterPage = await call<MessagesPage>(
      'GET',
      `/conversations/${dAC.body.id}/messages?after=${encodeURIComponent(p1.body.messages[47].createdAt)}`,
      { personId: carl },
    );
    check(
      afterPage.body.messages.map((m) => m.content).join('|') === 'msg 118|msg 119' && !afterPage.body.hasMore,
      'after= returns newer messages',
      afterPage.body,
    );
    const badBefore = await call('GET', `/conversations/${dAC.body.id}/messages?before=nope`, { personId: carl });
    check(badBefore.status === 400, 'invalid before 400', badBefore);
    const carlConv = await call<ConversationSummary>('GET', `/conversations/${dAC.body.id}`, { personId: carl });
    check(carlConv.body.unreadCount === 0, 'old seeded messages (before membership read) are not unread', carlConv.body.unreadCount);
  }

  // --- groups
  {
    const tooSmall = await call('POST', '/conversations/group', { personId: alex, body: { memberIds: [bea] } });
    check(
      tooSmall.status === 400 && (tooSmall.body as { message: string }).message === 'A group needs at least 3 members including you.',
      'group min 3',
      tooSmall,
    );
    const dupSelf = await call('POST', '/conversations/group', { personId: alex, body: { memberIds: [bea, bea, alex] } });
    check(dupSelf.status === 400, 'dupes and self do not count toward minimum', dupSelf);
    const unknown = await call('POST', '/conversations/group', {
      personId: alex,
      body: { memberIds: [bea, '00000000-0000-4000-8000-000000000000'] },
    });
    check(unknown.status === 400, 'unknown member 400', unknown);
  }
  const g = await call<ConversationSummary>('POST', '/conversations/group', {
    personId: bea,
    body: { memberIds: [dana, alex, carl, eli] },
  });
  check(g.status === 200 && g.body.type === 'group', 'create group', g);
  check(g.body.name === 'Bea Chen, Dana Evans, Alex Rivera +2', 'generated group name', g.body.name);
  check(g.body.adminPersonId === bea && g.body.members.length === 5, 'creator is admin; 5 members', g.body);
  const g3 = await call<ConversationSummary>('POST', '/conversations/group', {
    personId: alex,
    body: { memberIds: [bea, carl], name: '  Kitchen  ' },
  });
  check(g3.body.name === 'Kitchen', 'explicit group name trimmed', g3.body.name);
  const g3b = await call<ConversationSummary>('POST', '/conversations/group', {
    personId: alex,
    body: { memberIds: [bea, carl] },
  });
  check(g3b.body.name === 'Alex Rivera, Bea Chen, Carl Diaz', 'generated name without +N', g3b.body.name);

  // rename / transfer (admin only)
  {
    const notAdmin = await call('PATCH', `/conversations/${g.body.id}`, { personId: alex, body: { name: 'X' } });
    check(notAdmin.status === 403, 'non-admin rename 403', notAdmin);
    const emptyName = await call('PATCH', `/conversations/${g.body.id}`, { personId: bea, body: { name: '  ' } });
    check(emptyName.status === 400, 'empty rename 400', emptyName);
    const longName = await call('PATCH', `/conversations/${g.body.id}`, { personId: bea, body: { name: 'n'.repeat(101) } });
    check(longName.status === 400, 'long rename 400', longName);
    const renamed = await call<ConversationSummary>('PATCH', `/conversations/${g.body.id}`, { personId: bea, body: { name: 'Front of House' } });
    check(renamed.status === 200 && renamed.body.name === 'Front of House', 'rename', renamed.body);
    const directRename = await call('PATCH', `/conversations/${d1.body.id}`, { personId: alex, body: { name: 'Nope' } });
    check(directRename.status === 400, 'direct rename 400', directRename);
    const badAdmin = await call('PATCH', `/conversations/${g3.body.id}`, { personId: alex, body: { adminPersonId: eli } });
    check(badAdmin.status === 400, 'transfer to non-member 400', badAdmin);
  }

  // members
  {
    const notAdminAdd = await call('POST', `/conversations/${g3.body.id}/members`, { personId: bea, body: { personIds: [dana] } });
    check(notAdminAdd.status === 403, 'non-admin add 403', notAdminAdd);
    const added = await call<ConversationSummary>('POST', `/conversations/${g3.body.id}/members`, {
      personId: alex,
      body: { personIds: [dana, bea] },
    });
    check(added.status === 200 && added.body.members.length === 4, 'add members (ignores existing)', added.body.members);
    const removeSelf = await call('DELETE', `/conversations/${g3.body.id}/members/${alex}`, { personId: alex });
    check(removeSelf.status === 400, "can't remove yourself", removeSelf);
    const removed = await call<ConversationSummary>('DELETE', `/conversations/${g3.body.id}/members/${dana}`, { personId: alex });
    check(removed.status === 200 && removed.body.members.length === 3, 'remove member', removed.body.members);
    const removeAgain = await call('DELETE', `/conversations/${g3.body.id}/members/${dana}`, { personId: alex });
    check(removeAgain.status === 404, 'remove non-member 404', removeAgain);
    const notAdminRemove = await call('DELETE', `/conversations/${g3.body.id}/members/${carl}`, { personId: bea });
    check(notAdminRemove.status === 403, 'non-admin remove 403', notAdminRemove);
    const danaGone = await call('GET', `/conversations/${g3.body.id}`, { personId: dana });
    check(danaGone.status === 403, 'removed member loses access', danaGone);
    const directAdd = await call('POST', `/conversations/${d1.body.id}/members`, { personId: alex, body: { personIds: [carl] } });
    check(directAdd.status === 400, 'cannot add to direct', directAdd);
  }

  // leave
  {
    const adminLeave = await call('POST', `/conversations/${g3.body.id}/leave`, { personId: alex });
    check(
      adminLeave.status === 400 &&
        (adminLeave.body as { message: string }).message ===
          'You must transfer admin rights to another member before leaving the group.',
      'admin must transfer before leaving',
      adminLeave,
    );
    const transferred = await call<ConversationSummary>('PATCH', `/conversations/${g3.body.id}`, {
      personId: alex,
      body: { adminPersonId: bea },
    });
    check(transferred.body.adminPersonId === bea, 'transfer admin', transferred.body);
    const left = await call<OkResult>('POST', `/conversations/${g3.body.id}/leave`, { personId: alex });
    check(left.status === 200, 'old admin leaves', left);
    const carlLeaves = await call('POST', `/conversations/${g3.body.id}/leave`, { personId: carl });
    check(carlLeaves.status === 200, 'member leaves', carlLeaves);
    const lastLeaves = await call('POST', `/conversations/${g3.body.id}/leave`, { personId: bea });
    check(lastLeaves.status === 200, 'last member (admin) leaves', lastLeaves);
    const rows = await db.select().from(conversations).where(eq(conversations.id, g3.body.id));
    check(rows.length === 0, 'conversation deleted when last member leaves', rows.length);
    const directLeave = await call('POST', `/conversations/${d1.body.id}/leave`, { personId: alex });
    check(directLeave.status === 400, 'cannot leave a direct conversation', directLeave);
  }

  // deleted sender => senderName null; deleted admin => admin repaired
  {
    await call('POST', `/conversations/${g.body.id}/messages`, { personId: eli, body: { content: 'From Eli' } });
    await db.delete(people).where(eq(people.id, eli));
    const page = await call<MessagesPage>('GET', `/conversations/${g.body.id}/messages`, { personId: bea });
    const m = page.body.messages.find((x) => x.content === 'From Eli');
    check(m && m.senderId === null && m.senderName === null, 'former member message', m);
    const conv = await call<ConversationSummary>('GET', `/conversations/${g.body.id}`, { personId: bea });
    check(conv.body.lastMessage?.senderName === null, 'last message from former member', conv.body.lastMessage);
    check(conv.body.unreadCount === 1, 'null-sender messages count as unread', conv.body.unreadCount);

    // The admin (bea) gets deleted: a manager member (alex) becomes admin.
    await db.delete(people).where(eq(people.id, bea));
    const repaired = await call<ConversationSummary>('GET', `/conversations/${g.body.id}`, { personId: carl });
    check(repaired.body.adminPersonId === alex, 'admin reassigned to a manager member after admin deletion', repaired.body.adminPersonId);
    const alexRenames = await call<ConversationSummary>('PATCH', `/conversations/${g.body.id}`, { personId: alex, body: { name: 'FOH' } });
    check(alexRenames.status === 200 && alexRenames.body.name === 'FOH', 'new admin can rename', alexRenames);
  }

  // delete
  {
    const nonAdminDel = await call('DELETE', `/conversations/${g.body.id}`, { personId: carl });
    check(nonAdminDel.status === 403, 'non-admin cannot delete group', nonAdminDel);
    const adminDel = await call('DELETE', `/conversations/${g.body.id}`, { personId: alex });
    check(adminDel.status === 200, 'admin deletes group', adminDel);
    const delDirect = await call('DELETE', `/conversations/${dAC.body.id}`, { personId: carl });
    check(delDirect.status === 200, 'any member deletes direct', delDirect);
    const gone = await call('GET', `/conversations/${dAC.body.id}`, { personId: alex });
    check(gone.status === 404, 'direct deleted for both', gone);
    const leftover = await db.select().from(conversationMembers).where(eq(conversationMembers.conversationId, dAC.body.id));
    check(leftover.length === 0, 'memberships cascade', leftover.length);
    const recreated = await call<ConversationSummary>('POST', '/conversations/direct', { personId: carl, body: { personId: alex } });
    check(recreated.status === 200 && recreated.body.id !== dAC.body.id, 'direct can be recreated after delete', recreated.body);
  }

  console.log(`chat.test: ${passes} passed, ${failures} failed`);
  if (failures > 0) process.exit(1);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
