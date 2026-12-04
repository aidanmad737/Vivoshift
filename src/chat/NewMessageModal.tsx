import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Search, Shield } from 'lucide-react';
import { Modal } from '../components/ui/Modal';
import { Avatar, Segmented } from '../components/ui/bits';
import { useToast } from '../components/ui/Toast';
import { api } from '../api/client';
import { qk } from '../api/queries';
import { useCurrentPerson } from '../lib/currentPerson';
import { upsertConversation } from './chatData';
import type { ConversationSummary, CreateDirectInput, CreateGroupInput, Person } from '../../shared/types';
import './chat.css';

type Tab = 'direct' | 'group';

export function matchesPerson(p: Person, q: string) {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return p.name.toLowerCase().includes(s) || (p.email ?? '').toLowerCase().includes(s);
}

/** "New Message": Direct (click a person) or Group (pick 2+ people, optional name). */
export function NewMessageModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { people, me } = useCurrentPerson();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('direct');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [groupName, setGroupName] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setTab('direct');
      setQuery('');
      setSelected([]);
      setGroupName('');
      setBusy(false);
    }
  }, [open]);

  const others = useMemo(
    () => [...people].filter((p) => p.id !== me?.id).sort((a, b) => a.name.localeCompare(b.name)),
    [people, me],
  );
  const filtered = others.filter((p) => matchesPerson(p, query));

  const opened = (conv: ConversationSummary) => {
    upsertConversation(qc, me?.id ?? null, conv);
    void qc.invalidateQueries({ queryKey: qk.conversations });
    onClose();
    navigate(`/chat/${conv.id}`);
  };

  const startDirect = async (p: Person) => {
    if (busy) return;
    setBusy(true);
    try {
      const body: CreateDirectInput = { personId: p.id };
      opened(await api.post<ConversationSummary>('/conversations/direct', body));
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };

  const createGroup = async () => {
    if (busy || selected.length < 2) return;
    setBusy(true);
    try {
      const body: CreateGroupInput = { memberIds: selected, name: groupName.trim() || null };
      opened(await api.post<ConversationSummary>('/conversations/group', body));
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };

  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New Message"
      width={520}
      footer={
        tab === 'group' ? (
          <>
            <button type="button" className="btn btn-grey" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" disabled={selected.length < 2 || busy} onClick={createGroup}>
              Create
            </button>
          </>
        ) : undefined
      }
    >
      <div className="ch-nm">
        <Segmented<Tab>
          value={tab}
          onChange={setTab}
          options={[
            { value: 'direct', label: 'Direct' },
            { value: 'group', label: 'Group' },
          ]}
        />
        <div className="ch-search">
          <Search size={16} className="ch-search-icon" />
          <input
            className="input"
            placeholder="Search people..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
          />
        </div>
        {tab === 'group' && (
          <input
            className="input"
            placeholder="Group name (optional)"
            value={groupName}
            maxLength={100}
            onChange={(e) => setGroupName(e.target.value)}
          />
        )}
        <div className="ch-nm-count">
          {tab === 'direct' ? `${filtered.length} members found` : `${selected.length} selected (min 2)`}
        </div>
        <div className="ch-people">
          {filtered.length === 0 && <div className="ch-people-empty">No people match your search</div>}
          {filtered.map((p) =>
            tab === 'direct' ? (
              <button key={p.id} type="button" className="ch-person" onClick={() => startDirect(p)} disabled={busy}>
                <Avatar size={36} name={p.name} />
                <span className="ch-person-main">
                  <span className="ch-person-name">
                    {p.name}
                    {p.isManager && <Shield size={14} color="#2563EB" />}
                  </span>
                  {p.email && <span className="ch-person-sub">{p.email}</span>}
                </span>
              </button>
            ) : (
              <label key={p.id} className={`ch-person ${selected.includes(p.id) ? 'selected' : ''}`}>
                <input type="checkbox" checked={selected.includes(p.id)} onChange={() => toggle(p.id)} />
                <Avatar size={36} name={p.name} />
                <span className="ch-person-main">
                  <span className="ch-person-name">
                    {p.name}
                    {p.isManager && <Shield size={14} color="#2563EB" />}
                  </span>
                  {p.email && <span className="ch-person-sub">{p.email}</span>}
                </span>
              </label>
            ),
          )}
        </div>
      </div>
    </Modal>
  );
}
