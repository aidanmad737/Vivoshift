import { useState } from 'react';
import { Pencil, Tag, Trash2 } from 'lucide-react';
import type { Role } from '../../shared/types';
import { api } from '../api/client';
import { qk, usePeople, useRoles } from '../api/queries';
import { EmptyState, RoleTag, Spinner } from '../components/ui/bits';
import { useConfirm } from '../components/ui/Confirm';
import { useToast } from '../components/ui/Toast';
import { useInvalidate } from './components/common';
import { RoleModal } from './components/RoleModal';
import './manager.css';

export function RolesPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const invalidate = useInvalidate();
  const rolesQ = useRoles();
  const peopleQ = usePeople();
  const roles = rolesQ.data ?? [];
  const people = peopleQ.data ?? [];
  const [editing, setEditing] = useState<{ roleId: number | null } | null>(null);

  const remove = async (r: Role) => {
    const { confirmed } = await confirm({
      title: 'Delete Role',
      message: `Are you sure you want to delete "${r.name}"? This will permanently remove this role from all employees and cannot be undone.`,
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    try {
      await api.del(`/roles/${r.id}`);
      toast.success('Role deleted');
    } catch (e) {
      toast.error(e);
    } finally {
      // The server also drops the role from the preset template.
      await invalidate(qk.roles, qk.people, qk.shifts, qk.preset);
    }
  };

  if (rolesQ.isLoading) return <Spinner />;

  const editingRole = editing?.roleId != null ? roles.find((r) => r.id === editing.roleId) ?? null : null;

  return (
    <div className="page">
      <div className="page-header">
        <div className="page-title">Role Management</div>
        <div className="mg-header-actions">
          <button className="btn btn-primary" onClick={() => setEditing({ roleId: null })}>
            + Add Role
          </button>
        </div>
      </div>
      {rolesQ.error && <div className="error-text" style={{ marginBottom: 16 }}>Could not load roles: {(rolesQ.error as Error).message}</div>}

      {roles.length === 0 ? (
        <div className="card card-lg">
          <EmptyState icon={Tag} title="No roles created yet" subtitle="Add your first role to get started" />
        </div>
      ) : (
        <div className="card-grid">
          {roles.map((r) => {
            const count = people.filter((p) => p.roleIds.includes(r.id)).length;
            return (
              <div key={r.id} className="card mg-role-card">
                <div className="row">
                  <RoleTag role={r} />
                  <span className="muted xsmall">
                    {count} {count === 1 ? 'employee' : 'employees'}
                  </span>
                  <span className="spacer" />
                  <button className="btn btn-outline" style={{ minHeight: 32, padding: '4px 10px' }} onClick={() => setEditing({ roleId: r.id })}>
                    <Pencil size={14} /> Edit
                  </button>
                  <button className="btn btn-danger" style={{ minHeight: 32, padding: '4px 10px' }} onClick={() => remove(r)}>
                    <Trash2 size={14} /> Delete
                  </button>
                </div>
                <div>
                  <div className="small semibold" style={{ marginBottom: 6, color: 'var(--gray-700)' }}>
                    Tasks:
                  </div>
                  {r.tasks.length === 0 ? (
                    <span className="muted small">No tasks</span>
                  ) : (
                    <div className="mg-task-chips">
                      {r.tasks.map((t) => (
                        <span key={t} className="mg-task-chip">
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editing && (editing.roleId === null || editingRole) && (
        <RoleModal key={editing.roleId ?? 'new'} role={editingRole} people={people} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}
