import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, MessageCircle, MessageSquareOff } from 'lucide-react';
import { api } from '../api/client';
import { qk } from '../api/queries';
import { useCurrentPerson } from '../lib/currentPerson';
import { useIsMobile } from '../lib/useIsMobile';
import { EmptyState } from '../components/ui/bits';
import { ConversationList } from './ConversationList';
import { ChatThread } from './ChatThread';
import { NewMessageModal } from './NewMessageModal';
import { sortConversations, useConversations } from './chatData';
import type { ConversationSummary } from '../../shared/types';
import './chat.css';

/**
 * Chat (both apps). Desktop: split pane (320px list + thread). Mobile: the list at /chat and the
 * thread at /chat/:conversationId as separate screens (the shell hides the tab bar in a thread).
 */
export function ChatPage() {
  const { conversationId } = useParams<{ conversationId: string }>();
  const { me } = useCurrentPerson();
  const meId = me?.id ?? '';
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const [newOpen, setNewOpen] = useState(false);

  const convQ = useConversations();
  const conversations = useMemo(() => sortConversations(convQ.data ?? []), [convQ.data]);
  const fromList = conversationId ? conversations.find((c) => c.id === conversationId) : undefined;

  // A conversation that is not in the (possibly stale) list yet, e.g. just created elsewhere.
  const singleQ = useQuery({
    queryKey: [...qk.conversations, meId, 'one', conversationId],
    queryFn: () => api.get<ConversationSummary>(`/conversations/${conversationId}`),
    enabled: !!conversationId && convQ.isSuccess && !fromList,
    retry: false,
  });
  const active = fromList ?? (singleQ.isError ? undefined : singleQ.data);

  let thread;
  if (active) {
    thread = <ChatThread key={active.id} conversation={active} />;
  } else if (conversationId) {
    const stillLoading = convQ.isLoading || (convQ.isSuccess && (singleQ.isFetching || !singleQ.isFetched));
    thread = stillLoading ? (
      <div className="center-fill">
        <div className="spinner" />
      </div>
    ) : (
      <div className="ch-thread-missing">
        {isMobile && (
          <div className="ch-thread-head">
            <button type="button" className="icon-btn" onClick={() => navigate('/chat')} aria-label="Back to conversations">
              <ChevronLeft size={22} />
            </button>
          </div>
        )}
        <EmptyState
          icon={MessageSquareOff}
          title="Conversation not available"
          subtitle="It may have been deleted, or you are no longer a member."
          action={
            <button type="button" className="btn btn-secondary" onClick={() => navigate('/chat')}>
              Back to Chat
            </button>
          }
        />
      </div>
    );
  } else {
    thread = (
      <EmptyState
        icon={MessageCircle}
        title="Select a conversation"
        subtitle="Choose a conversation from the list, or start a new one."
        action={
          <button type="button" className="btn btn-primary" onClick={() => setNewOpen(true)}>
            New Message
          </button>
        }
      />
    );
  }

  const list = (
    <ConversationList
      conversations={conversations}
      loading={convQ.isLoading}
      error={convQ.error}
      onRetry={() => void convQ.refetch()}
      meId={meId}
      activeId={conversationId}
      onNew={() => setNewOpen(true)}
    />
  );

  return (
    <div className={`ch-page ${isMobile ? (conversationId ? 'ch-mobile-thread' : 'ch-mobile-list') : 'ch-desktop'}`}>
      {isMobile ? (
        conversationId ? (
          <div className="ch-pane-thread">{thread}</div>
        ) : (
          <div className="ch-pane-list">{list}</div>
        )
      ) : (
        <div className="ch-split">
          <div className="ch-pane-list">{list}</div>
          <div className="ch-pane-thread">{thread}</div>
        </div>
      )}
      <NewMessageModal open={newOpen} onClose={() => setNewOpen(false)} />
    </div>
  );
}
