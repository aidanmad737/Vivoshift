import { useQuery, type QueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { POLL, qk } from '../api/queries';
import { useCurrentPerson } from '../lib/currentPerson';
import type { ConversationSummary, Message } from '../../shared/types';

/** ISO string -> epoch ms. */
export const ts = (iso: string) => new Date(iso).getTime();

/** Query key for the current person's conversation list. */
export const conversationsKey = (personId: string | null) => [...qk.conversations, personId] as const;

/** Conversations the current person belongs to; polled every 15s and on focus. */
export function useConversations() {
  const { effectivePersonId } = useCurrentPerson();
  return useQuery({
    queryKey: conversationsKey(effectivePersonId),
    queryFn: () => api.get<ConversationSummary[]>('/conversations'),
    refetchInterval: POLL.list,
    refetchOnWindowFocus: true,
    enabled: !!effectivePersonId,
  });
}

/** Most recent activity first. */
export function sortConversations(list: ConversationSummary[]): ConversationSummary[] {
  const at = (c: ConversationSummary) => ts(c.lastMessage?.createdAt ?? c.updatedAt);
  return [...list].sort((a, b) => at(b) - at(a));
}

/** Insert or replace a conversation in the cached list. */
export function upsertConversation(qc: QueryClient, personId: string | null, conv: ConversationSummary) {
  qc.setQueryData<ConversationSummary[]>(conversationsKey(personId), (xs) => {
    if (!xs) return [conv];
    const i = xs.findIndex((c) => c.id === conv.id);
    if (i === -1) return [conv, ...xs];
    const next = [...xs];
    next[i] = conv;
    return next;
  });
}

export function removeConversation(qc: QueryClient, personId: string | null, id: string) {
  qc.setQueryData<ConversationSummary[]>(conversationsKey(personId), (xs) => xs?.filter((c) => c.id !== id));
}

export function patchConversation(qc: QueryClient, personId: string | null, id: string, patch: Partial<ConversationSummary>) {
  qc.setQueryData<ConversationSummary[]>(conversationsKey(personId), (xs) =>
    xs?.map((c) => (c.id === id ? { ...c, ...patch } : c)),
  );
}

/** Thread title: the other person's name (direct) or the group name. */
export function conversationTitle(c: ConversationSummary, meId: string): string {
  if (c.type === 'group') {
    const n = c.name?.trim();
    if (n) return n;
    const names = c.members.map((m) => m.name);
    return names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '') || 'Group';
  }
  return c.members.find((m) => m.personId !== meId)?.name ?? 'Former member';
}

function firstName(name: string) {
  return name.trim().split(/\s+/)[0] ?? name;
}

/** One-line preview of the last message ("You: ...", "Alex: ..." in groups). */
export function previewText(c: ConversationSummary, meId: string): string {
  const m = c.lastMessage;
  if (!m) return 'No messages yet';
  const text = m.content.replace(/\s+/g, ' ').trim();
  if (m.senderId === meId) return `You: ${text}`;
  if (c.type === 'group') return `${m.senderName ? firstName(m.senderName) : 'Former member'}: ${text}`;
  return text;
}

/** Merge messages by id and keep them chronological. Always returns a new array. */
export function mergeMessages(prev: Message[], incoming: Message[]): Message[] {
  const map = new Map<string, Message>();
  for (const m of prev) map.set(m.id, m);
  for (const m of incoming) map.set(m.id, m);
  return [...map.values()].sort((a, b) => ts(a.createdAt) - ts(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
