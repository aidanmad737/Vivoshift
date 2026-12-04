import { useNavigate } from 'react-router-dom';
import { MessageCircle, SquarePen, Users } from 'lucide-react';
import { Avatar, CountBadge, EmptyState } from '../components/ui/bits';
import { relativeTime } from '../lib/time';
import { errorMessage } from '../api/client';
import { conversationTitle, previewText } from './chatData';
import type { ConversationSummary } from '../../shared/types';
import './chat.css';

interface Props {
  conversations: ConversationSummary[];
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  meId: string;
  activeId?: string;
  onNew: () => void;
}

/** Left pane (desktop) / first screen (mobile): the conversation list. */
export function ConversationList({ conversations, loading, error, onRetry, meId, activeId, onNew }: Props) {
  const navigate = useNavigate();

  return (
    <div className="ch-list">
      <div className="ch-list-head">
        <div className="ch-list-title">Chat</div>
        <button type="button" className="icon-btn ch-new-btn" onClick={onNew} aria-label="New Message" title="New Message">
          <SquarePen size={20} />
        </button>
      </div>
      <div className="ch-list-body">
        {loading ? (
          <div className="center-fill">
            <div className="spinner" />
          </div>
        ) : error && conversations.length === 0 ? (
          <EmptyState
            icon={MessageCircle}
            title="Couldn't load conversations"
            subtitle={errorMessage(error)}
            action={
              <button type="button" className="btn btn-secondary" onClick={onRetry}>
                Try again
              </button>
            }
          />
        ) : conversations.length === 0 ? (
          <EmptyState
            icon={MessageCircle}
            title="No conversations yet"
            subtitle="Start a conversation with someone in your organization"
            action={
              <button type="button" className="btn btn-primary" onClick={onNew}>
                Start Conversation
              </button>
            }
          />
        ) : (
          conversations.map((c) => {
            const title = conversationTitle(c, meId);
            // The open thread marks itself read on every poll; don't flash a pill on it in between.
            const unreadCount = c.id === activeId ? 0 : c.unreadCount;
            const unread = unreadCount > 0;
            const when = c.lastMessage?.createdAt ?? c.updatedAt;
            return (
              <button
                key={c.id}
                type="button"
                className={`ch-row ${c.id === activeId ? 'active' : ''} ${unread ? 'unread' : ''}`}
                onClick={() => navigate(`/chat/${c.id}`)}
              >
                {c.type === 'group' ? (
                  <Avatar size={48}>
                    <Users size={22} />
                  </Avatar>
                ) : (
                  <Avatar size={48} name={title} />
                )}
                <span className="ch-row-main">
                  <span className="ch-row-top">
                    <span className="ch-row-name">{title}</span>
                    <span className="ch-row-time">{relativeTime(when)}</span>
                  </span>
                  <span className="ch-row-bottom">
                    <span className="ch-row-preview">{previewText(c, meId)}</span>
                    <CountBadge count={unreadCount} color="blue" />
                  </span>
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
