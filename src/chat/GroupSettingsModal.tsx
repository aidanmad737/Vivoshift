import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, Crown, LogOut, Search, UserPlus, X } from 'lucide-react';
import { Modal } from '../components/ui/Modal';
import { Avatar } from '../components/ui/bits';
import { useConfirm } from '../components/ui/Confirm';
import { useToast } from '../components/ui/Toast';
import { api } from '../api/client';
import { qk } from '../api/queries';
import { useCurrentPerson } from '../lib/currentPerson';
import { upsertConversation } from './chatData';
import { matchesPerson } from './NewMessageModal';
import type { AddMembersInput, ConversationSummary, OkResult, UpdateConversationInput } from '../../shared/types';
import './chat.css';

type Screen = 'main' | 'add' | 'transfer' | 'transferLeave';

interface Props {
  open: boolean;
  onClose: () => void;
  conversation: ConversationSummary;
  /** Called after the current person left (or deleted) the group. */
  onLeft: () => void;
}

export function GroupSettingsModal({ open, onClose, conversation: c, onLeft }: Props) {
  const { me, people } = useCurrentPerson();
  const meId = me?.id ?? '';
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const isAdmin = c.adminPersonId === meId;

  const [screen, setScreen] = useState<Screen>('main');
  const [name, setName] = useState(c.name ?? '');
  const [busy, setBusy] = useState(false);
  const [addSel, setAddSel] = useState<string[]>([]);
  const [addQuery, setAddQuery] = useState('');
  const [newAdmin, setNewAdmin] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setScreen('main');
      setName(c.name ?? '');
      setAddSel([]);
      setAddQuery('');
      setNewAdmin(null);
      setBusy(false);
    }
    // Reset only when (re)opened; polling updates to `c` must not wipe in-progress edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const members = useMemo(
    () =>
      [...c.members].sort((a, b) =>
        a.personId === c.adminPersonId ? -1 : b.personId === c.adminPersonId ? 1 : a.name.localeCompare(b.name),
      ),
    [c.members, c.adminPersonId],
  );
  const others = members.filter((m) => m.personId !== meId);
  const memberIds = new Set(c.members.map((m) => m.personId));
  const candidates = people
    .filter((p) => !memberIds.has(p.id))
    .sort((a, b) => a.name.localeCompare(b.name))
    .filter((p) => matchesPerson(p, addQuery));

  const applied = (conv: ConversationSummary) => {
    upsertConversation(qc, meId || null, conv);
    void qc.invalidateQueries({ queryKey: qk.conversations });
  };

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  const saveName = () =>
    run(async () => {
      const body: UpdateConversationInput = { name: name.trim() };
      applied(await api.patch<ConversationSummary>(`/conversations/${c.id}`, body));
      toast.success('Group name updated');
    });

  const removeMember = async (personId: string, memberName: string) => {
    const { confirmed } = await confirm({
      title: 'Remove Member',
      message: `Are you sure you want to remove ${memberName} from this group?`,
      confirmText: 'Remove',
    });
    if (!confirmed) return;
    await run(async () => {
      applied(await api.del<ConversationSummary>(`/conversations/${c.id}/members/${personId}`));
      toast.success(`${memberName} was removed from the group`);
    });
  };

  const addMembers = () =>
    run(async () => {
      const body: AddMembersInput = { personIds: addSel };
      applied(await api.post<ConversationSummary>(`/conversations/${c.id}/members`, body));
      toast.success(`Added ${addSel.length} member${addSel.length === 1 ? '' : 's'}`);
      setAddSel([]);
      setAddQuery('');
      setScreen('main');
    });

  const nameOf = (id: string | null) => c.members.find((m) => m.personId === id)?.name ?? 'this member';

  const transferAdmin = async () => {
    if (!newAdmin) return;
    const { confirmed } = await confirm({
      title: 'Transfer Admin Rights',
      message: `Make ${nameOf(newAdmin)} the group admin? You will become a regular member.`,
      confirmText: 'Transfer',
      color: '#2563EB',
    });
    if (!confirmed) return;
    await run(async () => {
      const body: UpdateConversationInput = { adminPersonId: newAdmin };
      applied(await api.patch<ConversationSummary>(`/conversations/${c.id}`, body));
      toast.success(`${nameOf(newAdmin)} is now the group admin`);
      setNewAdmin(null);
      setScreen('main');
    });
  };

  const leave = async () => {
    const { confirmed } = await confirm({
      title: 'Leave Group',
      message: 'Are you sure you want to leave this group? You will no longer see its messages.',
      confirmText: 'Leave Group',
    });
    if (!confirmed) return;
    await run(async () => {
      await api.post<OkResult>(`/conversations/${c.id}/leave`);
      toast.success('You left the group');
      onLeft();
    });
  };

  const transferAndLeave = async () => {
    if (!newAdmin) return;
    const { confirmed } = await confirm({
      title: 'Transfer Admin & Leave Group',
      message: `${nameOf(newAdmin)} will become the group admin and you will leave the group.`,
      confirmText: 'Transfer & Leave',
    });
    if (!confirmed) return;
    await run(async () => {
      const body: UpdateConversationInput = { adminPersonId: newAdmin };
      applied(await api.patch<ConversationSummary>(`/conversations/${c.id}`, body));
      await api.post<OkResult>(`/conversations/${c.id}/leave`);
      toast.success('You left the group');
      onLeft();
    });
  };

  /** The admin is the only member left: leaving means deleting the group. */
  const deleteLastGroup = async () => {
    const { confirmed } = await confirm({
      title: 'Delete Group',
      message: 'You are the last member of this group. Leaving will delete the group and its messages. This action cannot be undone.',
      confirmText: 'Delete Group',
    });
    if (!confirmed) return;
    await run(async () => {
      await api.del<OkResult>(`/conversations/${c.id}`);
      toast.success('Group deleted');
      onLeft();
    });
  };

  const onLeaveClick = () => {
    if (!isAdmin) return void leave();
    if (others.length === 0) return void deleteLastGroup();
    setNewAdmin(null);
    setScreen('transferLeave');
  };

  const back = (
    <button type="button" className="icon-btn" onClick={() => setScreen('main')} aria-label="Back">
      <ChevronLeft size={20} />
    </button>
  );

  const pickList = (
    <div className="ch-people">
      {others.map((m) => (
        <label key={m.personId} className={`ch-person ${newAdmin === m.personId ? 'selected' : ''}`}>
          <input type="radio" name="ch-new-admin" checked={newAdmin === m.personId} onChange={() => setNewAdmin(m.personId)} />
          <Avatar size={36} name={m.name} />
          <span className="ch-person-main">
            <span className="ch-person-name">{m.name}</span>
          </span>
        </label>
      ))}
    </div>
  );

  if (screen === 'add') {
    return (
      <Modal
        open={open}
        onClose={onClose}
        title="Add Members"
        headerLeft={back}
        width={520}
        footer={
          <>
            <button type="button" className="btn btn-grey" onClick={() => setScreen('main')}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" disabled={addSel.length === 0 || busy} onClick={addMembers}>
              {addSel.length > 0 ? `Add ${addSel.length} Member${addSel.length === 1 ? '' : 's'}` : 'Add Members'}
            </button>
          </>
        }
      >
        <div className="ch-nm">
          <div className="ch-search">
            <Search size={16} className="ch-search-icon" />
            <input className="input" placeholder="Search people..." value={addQuery} onChange={(e) => setAddQuery(e.target.value)} autoFocus />
          </div>
          <div className="ch-nm-count">{addSel.length} selected</div>
          <div className="ch-people">
            {candidates.length === 0 && (
              <div className="ch-people-empty">{addQuery ? 'No people match your search' : 'Everyone is already in this group'}</div>
            )}
            {candidates.map((p) => (
              <label key={p.id} className={`ch-person ${addSel.includes(p.id) ? 'selected' : ''}`}>
                <input
                  type="checkbox"
                  checked={addSel.includes(p.id)}
                  onChange={() => setAddSel((s) => (s.includes(p.id) ? s.filter((x) => x !== p.id) : [...s, p.id]))}
                />
                <Avatar size={36} name={p.name} />
                <span className="ch-person-main">
                  <span className="ch-person-name">{p.name}</span>
                  {p.email && <span className="ch-person-sub">{p.email}</span>}
                </span>
              </label>
            ))}
          </div>
        </div>
      </Modal>
    );
  }

  if (screen === 'transfer' || screen === 'transferLeave') {
    const leaving = screen === 'transferLeave';
    return (
      <Modal
        open={open}
        onClose={onClose}
        title={leaving ? 'Leave Group' : 'Transfer Admin Rights'}
        headerLeft={back}
        width={520}
        footer={
          <>
            <button type="button" className="btn btn-grey" onClick={() => setScreen('main')}>
              Cancel
            </button>
            {leaving ? (
              <button type="button" className="btn btn-danger" disabled={!newAdmin || busy} onClick={transferAndLeave}>
                Transfer Admin &amp; Leave Group
              </button>
            ) : (
              <button type="button" className="btn btn-primary" disabled={!newAdmin || busy} onClick={transferAdmin}>
                Transfer Admin Rights
              </button>
            )}
          </>
        }
      >
        <div className="ch-nm">
          {leaving ? (
            <div className="warn-box">You must transfer admin rights to another member before leaving the group.</div>
          ) : (
            <div className="info-box">Choose the member who will become the new group admin.</div>
          )}
          <div className="ch-nm-count">Select new admin</div>
          {pickList}
        </div>
      </Modal>
    );
  }

  const nameChanged = name.trim() !== (c.name ?? '').trim();
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Group Settings"
      width={520}
      headerRight={
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Done
        </button>
      }
    >
      <div className="ch-gs">
        <div className="field">
          <label className="label" htmlFor="ch-group-name">
            Group Name
          </label>
          {isAdmin ? (
            <div className="row">
              <input
                id="ch-group-name"
                className="input"
                value={name}
                maxLength={100}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && nameChanged && name.trim()) void saveName();
                }}
              />
              <button type="button" className="btn btn-primary btn-lg" disabled={!nameChanged || !name.trim() || busy} onClick={saveName}>
                Save
              </button>
            </div>
          ) : (
            <>
              <input id="ch-group-name" className="input" value={c.name ?? ''} readOnly disabled />
              <div className="help">Only the admin can change the group name</div>
            </>
          )}
        </div>

        <div className="ch-gs-members-head">
          <div className="label" style={{ margin: 0 }}>
            Members ({c.members.length})
          </div>
          {isAdmin && (
            <button type="button" className="btn btn-secondary" onClick={() => setScreen('add')}>
              <UserPlus size={16} />
              Add Members
            </button>
          )}
        </div>
        <div className="ch-gs-members">
          {members.map((m) => {
            const isMe = m.personId === meId;
            const isMemberAdmin = m.personId === c.adminPersonId;
            return (
              <div key={m.personId} className="ch-gs-member">
                <Avatar size={36} name={m.name} />
                <span className="ch-person-main">
                  <span className="ch-person-name">
                    {m.name}
                    {isMe && <span className="ch-you"> (You)</span>}
                  </span>
                  <span className={`ch-gs-role ${isMemberAdmin ? 'admin' : ''}`}>
                    {isMemberAdmin && <Crown size={12} />}
                    {isMemberAdmin ? 'Admin' : 'Member'}
                  </span>
                </span>
                {isAdmin && !isMe && (
                  <button
                    type="button"
                    className="icon-btn danger"
                    onClick={() => removeMember(m.personId, m.name)}
                    aria-label={`Remove ${m.name}`}
                    title="Remove from group"
                    disabled={busy}
                  >
                    <X size={18} />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <div className="ch-gs-actions">
          {isAdmin && (
            <button
              type="button"
              className="btn btn-secondary btn-lg btn-block"
              disabled={others.length === 0}
              onClick={() => {
                setNewAdmin(null);
                setScreen('transfer');
              }}
            >
              <Crown size={16} />
              Transfer Admin Rights
            </button>
          )}
          <button type="button" className="btn btn-lg btn-block ch-leave-btn" onClick={onLeaveClick} disabled={busy}>
            <LogOut size={16} />
            Leave Group
          </button>
        </div>
      </div>
    </Modal>
  );
}
