import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Person, Role, SetPersonRolesInput } from '../../../shared/types';
import { api } from '../../api/client';
import { qk } from '../../api/queries';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { RoleTag } from '../../components/ui/bits';

/** "Manage Roles - {name}": each toggle saves immediately via PUT /people/:id/roles. */
export function PersonRolesModal({ person, roles, onClose }: { person: Person; roles: Role[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [roleIds, setRoleIds] = useState<number[]>(person.roleIds);
  const [saving, setSaving] = useState(false);

  const toggle = async (roleId: number, on: boolean) => {
    const prev = roleIds;
    const next = on ? [...roleIds, roleId] : roleIds.filter((x) => x !== roleId);
    setRoleIds(next);
    setSaving(true);
    try {
      const body: SetPersonRolesInput = { roleIds: next };
      const updated = await api.put<Person>(`/people/${person.id}/roles`, body);
      qc.setQueryData<Person[]>(qk.people, (old) => old?.map((p) => (p.id === updated.id ? updated : p)));
      void qc.invalidateQueries({ queryKey: qk.people });
    } catch (e) {
      setRoleIds(prev);
      toast.error(e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Manage Roles - ${person.name}`}
      width={520}
      footer={
        <button className="btn btn-primary" onClick={onClose}>
          Done
        </button>
      }
    >
      {roles.length === 0 ? (
        <div className="empty">
          <div className="empty-sub">No roles created yet. Create a role first to assign to employees.</div>
        </div>
      ) : (
        <div className="col" style={{ gap: 4 }}>
          {roles.map((r) => (
            <label key={r.id} className="check-row mg-role-check">
              <input type="checkbox" checked={roleIds.includes(r.id)} disabled={saving} onChange={(e) => toggle(r.id, e.target.checked)} style={{ marginTop: 2 }} />
              <div>
                <RoleTag role={r} />
                {r.tasks.length > 0 && (
                  <ul>
                    {r.tasks.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                )}
              </div>
            </label>
          ))}
        </div>
      )}
    </Modal>
  );
}
