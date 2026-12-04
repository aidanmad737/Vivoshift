import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ChevronDown, ChevronLeft, ChevronUp, MessageCircle, MoreHorizontal, Search, Send, Settings, Trash2, Users, X } from 'lucide-react';
import { ApiError, api, errorMessage } from '../api/client';
import { POLL, qk } from '../api/queries';
import { useCurrentPerson } from '../lib/currentPerson';
import { useIsMobile } from '../lib/useIsMobile';
import { dayjs, fmtTime } from '../lib/time';
import { Avatar, Dropdown, EmptyState } from '../components/ui/bits';
import { useConfirm } from '../components/ui/Confirm';
import { useToast } from '../components/ui/Toast';
import { conversationTitle, mergeMessages, patchConversation, removeConversation, ts } from './chatData';
import { GroupSettingsModal } from './GroupSettingsModal';
import type { ConversationSummary, Message, MessagesPage, OkResult, SendMessageInput } from '../../shared/types';
import './chat.css';

const MAX_LEN = 1000;
const GROUP_WINDOW_MS = 5 * 60_000;

interface PendingMessage {
  tempId: string;
  content: string;
  createdAt: string;
}

interface DisplayMessage {
  key: string;
  id: string | null;
  senderId: string | null;
  senderName: string | null;
  content: string;
  createdAt: string;
  pending: boolean;
}

function dayLabel(iso: string): string {
  const d = dayjs(iso);
  const today = dayjs().startOf('day');
  if (d.isSame(today, 'day')) return 'Today';
  if (d.isSame(today.subtract(1, 'day'), 'day')) return 'Yesterday';
  if (d.isSame(today, 'year')) return d.format('dddd, MMMM D');
  return d.format('MMMM D, YYYY');
}

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function highlight(content: string, q: string): ReactNode {
  if (!q) return content;
  const parts = content.split(new RegExp(`(${escapeRegExp(q)})`, 'gi'));
  return parts.map((part, i) => (i % 2 === 1 ? <mark key={i} className="ch-mark">{part}</mark> : <Fragment key={i}>{part}</Fragment>));
}

/** One open conversation: header, messages (polled every 4s), composer. Mount with key={conversation.id}. */
export function ChatThread({ conversation: c }: { conversation: ConversationSummary }) {
  const { me } = useCurrentPerson();
  const meId = me?.id ?? '';
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const id = c.id;
  const isGroup = c.type === 'group';
  const title = conversationTitle(c, meId);

  const [msgs, setMsgs] = useState<Message[]>([]);
  const msgsRef = useRef<Message[]>(msgs);
  msgsRef.current = msgs;
  const [hasMore, setHasMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const [text, setText] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showNewPill, setShowNewPill] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [matchIdx, setMatchIdx] = useState(0);

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const nearBottomRef = useRef(true);
  const lastKeyRef = useRef<string | null | undefined>(null);
  const prependRef = useRef<{ height: number; top: number } | null>(null);

  // Latest page, polled while the thread is open. Each fetch also marks the thread read.
  const latestQ = useQuery({
    queryKey: [...qk.messages(id), meId],
    queryFn: async () => {
      const page = await api.get<MessagesPage>(`/conversations/${id}/messages?limit=50`);
      api
        .post<OkResult>(`/conversations/${id}/read`)
        .then(() => {
          patchConversation(qc, meId || null, id, { unreadCount: 0 });
          void qc.invalidateQueries({ queryKey: qk.badges });
        })
        .catch(() => {
          /* read receipts are best-effort; the next poll retries */
        });
      return page;
    },
    refetchInterval: POLL.thread,
    refetchOnWindowFocus: true,
    staleTime: 0,
    retry: 1,
  });

  useEffect(() => {
    const page = latestQ.data;
    if (!page) return;
    const prev = msgsRef.current;
    const newestKnown = prev[prev.length - 1];
    const oldestInPage = page.messages[0];
    if (loaded && page.hasMore && newestKnown && oldestInPage && ts(oldestInPage.createdAt) > ts(newestKnown.createdAt)) {
      // More than a page arrived since the last poll (e.g. the tab was in the background):
      // restart from the latest page so there is no silent gap; "Load more" pages back from here.
      setMsgs(page.messages);
      setHasMore(true);
      return;
    }
    setMsgs((cur) => mergeMessages(cur, page.messages));
    if (!loaded) {
      setHasMore(page.hasMore);
      setLoaded(true);
    }
  }, [latestQ.data, loaded]);

  // Deleted elsewhere, or I was removed: refresh the list now so the page shows "not available"
  // instead of the stale thread until the next 15s list poll.
  useEffect(() => {
    const e = latestQ.error;
    if (e instanceof ApiError && (e.status === 403 || e.status === 404)) {
      void qc.invalidateQueries({ queryKey: qk.conversations });
      void qc.invalidateQueries({ queryKey: qk.badges });
    }
  }, [latestQ.error, qc]);

  // Keep the list preview fresh when the newest message changes.
  const newestId = msgs.length ? msgs[msgs.length - 1].id : null;
  const prevNewest = useRef<string | null>(null);
  useEffect(() => {
    if (prevNewest.current !== null && newestId !== prevNewest.current) {
      void qc.invalidateQueries({ queryKey: qk.conversations });
    }
    prevNewest.current = newestId;
  }, [newestId, qc]);

  const items: DisplayMessage[] = useMemo(
    () => [
      ...msgs.map((m) => ({ key: m.id, id: m.id, senderId: m.senderId, senderName: m.senderName, content: m.content, createdAt: m.createdAt, pending: false })),
      ...pending.map((p) => ({ key: p.tempId, id: null, senderId: meId, senderName: me?.name ?? null, content: p.content, createdAt: p.createdAt, pending: true })),
    ],
    [msgs, pending, meId, me?.name],
  );

  // ---- search ----
  const q = search.trim();
  const matches = useMemo(() => {
    if (!searchOpen || !q) return [] as string[];
    const lower = q.toLowerCase();
    return items.filter((m) => !m.pending && m.content.toLowerCase().includes(lower)).map((m) => m.key);
  }, [items, q, searchOpen]);
  const currentMatch = matches.length ? matches[Math.min(matchIdx, matches.length - 1)] : null;

  // Start at the newest match whenever the query changes.
  useEffect(() => {
    setMatchIdx(Math.max(0, matches.length - 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, searchOpen]);

  useEffect(() => {
    if (!currentMatch) return;
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-msg-key="${currentMatch}"]`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [currentMatch]);

  const closeSearch = () => {
    setSearchOpen(false);
    setSearch('');
  };

  // ---- scrolling ----
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    if (nearBottomRef.current) setShowNewPill(false);
  };

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    nearBottomRef.current = true;
    setShowNewPill(false);
  }, []);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (prependRef.current) {
      // Older messages were added above: keep the viewport where it was.
      el.scrollTop = el.scrollHeight - prependRef.current.height + prependRef.current.top;
      prependRef.current = null;
      return;
    }
    const last = items[items.length - 1];
    const key = last?.key;
    if (key !== lastKeyRef.current) {
      lastKeyRef.current = key;
      if (!last) return;
      if (nearBottomRef.current || last.senderId === meId) {
        el.scrollTop = el.scrollHeight;
        nearBottomRef.current = true;
      } else if (!searchOpen) {
        setShowNewPill(true);
      }
    }
  }, [items, meId, searchOpen]);

  const loadOlder = async () => {
    const oldest = msgs[0];
    if (!oldest || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await api.get<MessagesPage>(
        `/conversations/${id}/messages?before=${encodeURIComponent(oldest.createdAt)}&limit=50`,
      );
      const el = scrollRef.current;
      if (el && page.messages.length) prependRef.current = { height: el.scrollHeight, top: el.scrollTop };
      setMsgs((prev) => mergeMessages(prev, page.messages));
      setHasMore(page.hasMore);
    } catch (e) {
      toast.error(e);
    } finally {
      setLoadingOlder(false);
    }
  };

  // ---- composer ----
  const autoGrow = () => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  };
  useLayoutEffect(autoGrow, [text]);

  const send = async () => {
    const content = text.trim();
    if (!content) return;
    const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setPending((p) => [...p, { tempId, content, createdAt: new Date().toISOString() }]);
    setText('');
    nearBottomRef.current = true;
    try {
      const body: SendMessageInput = { content };
      const m = await api.post<Message>(`/conversations/${id}/messages`, body);
      setMsgs((prev) => mergeMessages(prev, [m]));
      setPending((p) => p.filter((x) => x.tempId !== tempId));
      void qc.invalidateQueries({ queryKey: qk.conversations });
    } catch (e) {
      setPending((p) => p.filter((x) => x.tempId !== tempId));
      toast.error(e, 'Message not sent');
      setText((t) => t || content);
    }
  };

  // ---- conversation actions ----
  const deleteConversation = async () => {
    const { confirmed } = await confirm({
      title: 'Delete Conversation',
      message: 'Are you sure you want to delete this conversation? It will be deleted for both of you. This action cannot be undone.',
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    try {
      await api.del<OkResult>(`/conversations/${id}`);
      removeConversation(qc, meId || null, id);
      void qc.invalidateQueries({ queryKey: qk.conversations });
      void qc.invalidateQueries({ queryKey: qk.badges });
      toast.success('Conversation deleted');
      navigate('/chat');
    } catch (e) {
      toast.error(e);
    }
  };

  const onLeftGroup = () => {
    setSettingsOpen(false);
    removeConversation(qc, meId || null, id);
    void qc.invalidateQueries({ queryKey: qk.conversations });
    void qc.invalidateQueries({ queryKey: qk.badges });
    navigate('/chat');
  };

  // ---- render ----
  const errorBeforeLoad = latestQ.isError && !loaded;

  let body: ReactNode;
  if (!loaded && latestQ.isLoading) {
    body = (
      <div className="center-fill">
        <div className="spinner" />
      </div>
    );
  } else if (errorBeforeLoad) {
    body = (
      <EmptyState
        icon={MessageCircle}
        title="Couldn't load messages"
        subtitle={errorMessage(latestQ.error)}
        action={
          <button type="button" className="btn btn-secondary" onClick={() => void latestQ.refetch()}>
            Try again
          </button>
        }
      />
    );
  } else if (items.length === 0) {
    body = <EmptyState icon={MessageCircle} title="No messages yet" subtitle="Start the conversation by sending a message" />;
  } else {
    body = (
      <>
        {hasMore && (
          <div className="ch-load-more">
            <button type="button" className="btn btn-outline" onClick={loadOlder} disabled={loadingOlder}>
              {loadingOlder ? 'Loading...' : 'Load more messages'}
            </button>
          </div>
        )}
        {items.map((m, i) => {
          const prev = items[i - 1];
          const next = items[i + 1];
          const mine = m.senderId === meId && m.senderId !== null;
          const newDay = !prev || !dayjs(prev.createdAt).isSame(dayjs(m.createdAt), 'day');
          const continues = !!prev && !newDay && prev.senderId === m.senderId && ts(m.createdAt) - ts(prev.createdAt) <= GROUP_WINDOW_MS;
          const continuedByNext =
            !!next && next.senderId === m.senderId && dayjs(next.createdAt).isSame(dayjs(m.createdAt), 'day') && ts(next.createdAt) - ts(m.createdAt) <= GROUP_WINDOW_MS;
          const isMatch = matches.includes(m.key);
          return (
            <Fragment key={m.key}>
              {newDay && (
                <div className="ch-day">
                  <span>{dayLabel(m.createdAt)}</span>
                </div>
              )}
              <div
                className={`ch-msg ${mine ? 'mine' : 'theirs'} ${continues ? 'cont' : 'first'} ${continuedByNext ? 'has-next' : ''}`}
                data-msg-key={m.key}
              >
                {isGroup && !mine && !continues && <div className="ch-sender">{m.senderName ?? 'Former member'}</div>}
                <div
                  className={`ch-bubble ${m.pending ? 'pending' : ''} ${isMatch ? 'match' : ''} ${currentMatch === m.key ? 'current' : ''}`}
                >
                  <div className="ch-text">{isMatch ? highlight(m.content, q) : m.content}</div>
                  <div className="ch-time">{m.pending ? 'Sending...' : fmtTime(m.createdAt)}</div>
                </div>
              </div>
            </Fragment>
          );
        })}
      </>
    );
  }

  const memberCount = c.members.length;
  const canSend = text.trim().length > 0;

  return (
    <div className="ch-thread">
      <div className="ch-thread-head">
        {isMobile && (
          <button type="button" className="icon-btn" onClick={() => navigate('/chat')} aria-label="Back to conversations">
            <ChevronLeft size={22} />
          </button>
        )}
        {isGroup ? (
          <Avatar size={40}>
            <Users size={18} />
          </Avatar>
        ) : (
          <Avatar size={40} name={title} />
        )}
        <div className="ch-thread-title-wrap">
          <div className="ch-thread-title">{title}</div>
          {isGroup && (
            <button type="button" className="ch-thread-sub" onClick={() => setSettingsOpen(true)}>
              {memberCount} member{memberCount === 1 ? '' : 's'}
            </button>
          )}
        </div>
        {isGroup ? (
          <button type="button" className="icon-btn" onClick={() => setSettingsOpen(true)} aria-label="Group settings" title="Group settings">
            <Settings size={20} />
          </button>
        ) : (
          <Dropdown
            align="right"
            width={220}
            trigger={(open, toggle) => (
              <button type="button" className={`icon-btn ${open ? 'ch-active' : ''}`} onClick={toggle} aria-label="Conversation options">
                <MoreHorizontal size={20} />
              </button>
            )}
          >
            {(close) => (
              <>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close();
                    setSearchOpen(true);
                  }}
                >
                  <Search size={16} />
                  Search in Conversation
                </button>
                <button
                  type="button"
                  className="menu-item danger"
                  onClick={() => {
                    close();
                    void deleteConversation();
                  }}
                >
                  <Trash2 size={16} />
                  Delete Conversation
                </button>
              </>
            )}
          </Dropdown>
        )}
      </div>

      {searchOpen && (
        <div className="ch-searchbar">
          <Search size={16} color="#6B7280" />
          <input
            className="ch-searchbar-input"
            placeholder="Search in conversation..."
            value={search}
            autoFocus
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                closeSearch();
              } else if (e.key === 'Enter' && matches.length) {
                e.preventDefault();
                // Enter: previous (older) match; Shift+Enter: next (newer).
                setMatchIdx((i) => (e.shiftKey ? (i + 1) % matches.length : (i - 1 + matches.length) % matches.length));
              }
            }}
          />
          <span className="ch-searchbar-count">
            {q ? (matches.length ? `${Math.min(matchIdx, matches.length - 1) + 1} of ${matches.length}` : 'No matches') : ''}
          </span>
          <button
            type="button"
            className="icon-btn"
            disabled={matches.length < 2}
            onClick={() => setMatchIdx((i) => (i - 1 + matches.length) % matches.length)}
            aria-label="Previous match"
          >
            <ChevronUp size={18} />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={matches.length < 2}
            onClick={() => setMatchIdx((i) => (i + 1) % matches.length)}
            aria-label="Next match"
          >
            <ChevronDown size={18} />
          </button>
          <button type="button" className="icon-btn" onClick={closeSearch} aria-label="Close search">
            <X size={18} />
          </button>
        </div>
      )}

      <div className="ch-messages-wrap">
        <div className="ch-messages" ref={scrollRef} onScroll={onScroll}>
          {body}
        </div>
        {showNewPill && (
          <button type="button" className="ch-new-pill" onClick={() => scrollToBottom(true)}>
            <ArrowDown size={14} />
            New messages
          </button>
        )}
      </div>

      <div className="ch-composer">
        <div className="ch-input-wrap">
          <textarea
            ref={inputRef}
            className="ch-input"
            rows={1}
            placeholder="Type a message..."
            maxLength={MAX_LEN}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            aria-label="Message"
          />
          {text.length >= MAX_LEN - 100 && (
            <span className={`ch-counter ${text.length >= MAX_LEN ? 'max' : ''}`}>
              {text.length}/{MAX_LEN}
            </span>
          )}
        </div>
        <button type="button" className="ch-send" onClick={() => void send()} disabled={!canSend} aria-label="Send message">
          <Send size={18} />
        </button>
      </div>

      {isGroup && (
        <GroupSettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} conversation={c} onLeft={onLeftGroup} />
      )}
    </div>
  );
}
