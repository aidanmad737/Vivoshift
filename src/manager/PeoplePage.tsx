import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarX, Pencil, Settings, Shield, ShieldOff, Tag, Trash2, Users } from 'lucide-react';
import type { Person, Unavailability } from '../../shared/types';
import { api } from '../api/client';
import { qk, rolesById as toRolesById, usePeople, useRoles } from '../api/queries';
import { useMe } from '../lib/currentPerson';
import { DAY_NAMES } from '../lib/time';
import { Dropdown, EmptyState, RoleTags, Spinner } from '../components/ui/bits';
import { useConfirm } from '../components/ui/Confirm';
import { useToast } from '../components/ui/Toast';
import { useInvalidate } from './components/common';
import { PersonModal } from './components/PersonModal';
import { PersonRolesModal } from './components/PersonRolesModal';
import { sortUnavailability, UnavailabilityModal } from './components/UnavailabilityModal';
import './manager.css';

type Dialog =
  | { kind: 'add' }
  | { kind: 'edit'; personId: string }
  | { kind: 'roles'; personId: string }
  | { kind: 'unavailability'; personId: string }
  | null;

export function PeoplePage() {
  const me = useMe();
  const toast = useToast();
  const confirm = useConfirm();
  const invalidate = useInvalidate();
  const peopleQ = usePeople();
  const rolesQ = useRoles();
  const roles = rolesQ.data ?? [];
  const rolesMap = useMemo(() => toRolesById(rolesQ.data), [rolesQ.data]);
  const unavQ = useQuery({
    queryKey: qk.unavailabilityFor('all'),
    queryFn: () => api.get<Unavailability[]>('/unavailability'),
  });
  const [dialog, setDialog] = useState<Dialog>(null);

  const people = useMemo(() => [...(peopleQ.data ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [peopleQ.data]);
  const unavByPerson = useMemo(() => {
    const m = new Map<string, Unavailability[]>();
    for (const u of sortUnavailability(unavQ.data ?? [])) {
      const arr = m.get(u.personId) ?? [];
      arr.push(u);
      m.set(u.personId, arr);
    }
    return m;
  }, [unavQ.data]);

  const dialogPerson = dialog && dialog.kind !== 'add' ? people.find((p) => p.id === dialog.personId) : undefined;

  const toggleManager = async (p: Person) => {
    try {
      await api.post<Person>(`/people/${p.id}/${p.isManager ? 'demote' : 'promote'}`);
      toast.success(p.isManager ? `${p.name} is no longer a manager` : `${p.name} is now a manager`);
    } catch (e) {
      toast.error(e);
    } finally {
      await invalidate(qk.people, qk.badges);
    }
  };

  const remove = async (p: Person) => {
    const { confirmed } = await confirm({
      title: 'Delete Person',
      message: (
        <>
          <div>Are you sure you want to delete "{p.name}"?</div>
          <div className="warn-box" style={{ textAlign: 'left', marginTop: 12, whiteSpace: 'normal' }}>
            <div>This will permanently remove:</div>
            <div>• All their assigned shifts</div>
            <div>• All their time-off records</div>
            <div>• All their pending requests</div>
            <div className="semibold" style={{ marginTop: 4 }}>
              This action cannot be undone.
            </div>
          </div>
        </>
      ),
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    try {
      await api.del(`/people/${p.id}`);
      toast.success(`${p.name} deleted`);
    } catch (e) {
      toast.error(e);
    } finally {
      await invalidate(qk.people, qk.shifts, qk.timeOff, qk.swaps, qk.unavailability, qk.conversations, qk.badges, qk.notifications);
    }
  };

  if (peopleQ.isLoading) return <Spinner />;

  return (
    <div className="page">
      <div className="page-header">
        <div className="page-title">People</div>
        <div className="mg-header-actions">
          <button className="btn btn-primary" onClick={() => setDialog({ kind: 'add' })}>
            + Add Person
          </button>
        </div>
      </div>

      {people.length === 0 ? (
        <div className="card card-lg">
          <EmptyState icon={Users} title="No people yet" subtitle="Add your team to start scheduling" />
        </div>
      ) : (
        <div className="card-grid">
          {people.map((p) => {
            const unav = unavByPerson.get(p.id) ?? [];
            const isSelf = p.id === me.id;
            return (
              <div key={p.id} className="card mg-person-card">
                <div className="mg-person-head">
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                      <span className="mg-person-name">{p.name}</span>
                      {p.isManager && (
                        <span className="mg-manager-badge">
                          <Shield size={12} /> Manager
                        </span>
                      )}
                    </div>
                    {p.email && <div className="mg-person-email">{p.email}</div>}
                  </div>
                  <Dropdown
                    align="right"
                    width={200}
                    trigger={(_open, toggle) => (
                      <button className="icon-btn" onClick={toggle} aria-label={`Options for ${p.name}`}>
                        <Settings size={18} />
                      </button>
                    )}
                  >
                    {(close) => (
                      <>
                        <button
                          className="menu-item"
                          onClick={() => {
                            close();
                            setDialog({ kind: 'edit', personId: p.id });
                          }}
                        >
                          <Pencil size={16} /> Edit
                        </button>
                        <button
                          className="menu-item"
                          onClick={() => {
                            close();
                            setDialog({ kind: 'roles', personId: p.id });
                          }}
                        >
                          <Tag size={16} /> Roles
                        </button>
                        <button
                          className="menu-item"
                          onClick={() => {
                            close();
                            setDialog({ kind: 'unavailability', personId: p.id });
                          }}
                        >
                          <CalendarX size={16} /> Unavailability
                        </button>
                        <button
                          className="menu-item"
                          onClick={() => {
                            close();
                            void toggleManager(p);
                          }}
                        >
                          {p.isManager ? <ShieldOff size={16} /> : <Shield size={16} />}
                          {p.isManager ? 'Remove Manager' : 'Make Manager'}
                        </button>
                        {!isSelf && (
                          <button
                            className="menu-item danger"
                            onClick={() => {
                              close();
                              void remove(p);
                            }}
                          >
                            <Trash2 size={16} /> Delete
                          </button>
                        )}
                      </>
                    )}
                  </Dropdown>
                </div>
                <RoleTags roleIds={p.roleIds} rolesById={rolesMap} />
                {unav.length > 0 && (
                  <div className="mg-unavail">
                    <span className="mg-unavail-label">Unavailable:</span>
                    {unav.slice(0, 3).map((u) => (
                      <span key={u.id} className="grey-tag">
                        {DAY_NAMES[u.dayOfWeek]} {u.startTime}-{u.endTime}
                      </span>
                    ))}
                    {unav.length > 3 && <span className="grey-tag">+{unav.length - 3} more</span>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {dialog?.kind === 'add' && <PersonModal person={null} roles={roles} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'edit' && dialogPerson && <PersonModal person={dialogPerson} roles={roles} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'roles' && dialogPerson && <PersonRolesModal person={dialogPerson} roles={roles} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'unavailability' && dialogPerson && <UnavailabilityModal person={dialogPerson} onClose={() => setDialog(null)} />}
    </div>
  );
}
