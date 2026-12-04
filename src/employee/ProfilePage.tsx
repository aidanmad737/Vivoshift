import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { qk, rolesById, useRoles } from '../api/queries';
import { useMe } from '../lib/currentPerson';
import { Avatar, RoleTag } from '../components/ui/bits';
import { useToast } from '../components/ui/Toast';
import type { Person, UpdatePersonInput } from '../../shared/types';
import './employee.css';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function ProfilePage() {
  const me = useMe();
  const toast = useToast();
  const qc = useQueryClient();
  const rolesQ = useRoles();
  const roleMap = rolesById(rolesQ.data);
  const [name, setName] = useState(me.name);
  const [email, setEmail] = useState(me.email ?? '');

  // Reset the form when switching person or after the server copy changes.
  useEffect(() => {
    setName(me.name);
    setEmail(me.email ?? '');
  }, [me.id, me.name, me.email]);

  const save = useMutation({
    mutationFn: (input: UpdatePersonInput) => api.patch<Person>(`/people/${me.id}`, input),
    onSuccess: () => {
      toast.success('Profile updated');
      qc.invalidateQueries({ queryKey: qk.people });
    },
    onError: (e) => toast.error(e),
  });

  const trimmedName = name.trim();
  const trimmedEmail = email.trim();
  const nameError = trimmedName ? null : 'Name is required';
  const emailError = trimmedEmail && !EMAIL_RE.test(trimmedEmail) ? 'Please enter a valid email address' : null;
  const dirty = trimmedName !== me.name || (trimmedEmail || null) !== (me.email ?? null);
  const canSave = dirty && !nameError && !emailError && !save.isPending;

  const onSave = (e: FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    save.mutate({ name: trimmedName, email: trimmedEmail || null });
  };

  const myRoles = me.roleIds.map((id) => roleMap.get(id)).filter((r): r is NonNullable<typeof r> => !!r);

  return (
    <div className="page emp-page">
      <div className="page-header">
        <h1 className="page-title">Profile</h1>
      </div>
      <div className="emp-profile">
        <form className="card card-lg" onSubmit={onSave}>
          <div className="row" style={{ gap: 16, marginBottom: 20 }}>
            <Avatar name={me.name} size={64} />
            <div className="col" style={{ gap: 2, minWidth: 0 }}>
              <div className="emp-profile-name">{me.name}</div>
              {me.email && <div className="small" style={{ color: '#2563EB' }}>{me.email}</div>}
              {me.isManager && <span className="grey-tag" style={{ alignSelf: 'flex-start' }}>Manager</span>}
            </div>
          </div>
          <div className="field">
            <label className="label" htmlFor="emp-profile-name">
              Name
            </label>
            <input id="emp-profile-name" className="input" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
            {nameError && <div className="help" style={{ color: '#991B1B' }}>{nameError}</div>}
          </div>
          <div className="field">
            <label className="label" htmlFor="emp-profile-email">
              Email
            </label>
            <input
              id="emp-profile-email"
              className="input"
              type="email"
              value={email}
              placeholder="you@example.com"
              onChange={(e) => setEmail(e.target.value)}
            />
            {emailError && <div className="help" style={{ color: '#991B1B' }}>{emailError}</div>}
          </div>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-grey"
              disabled={!dirty || save.isPending}
              onClick={() => {
                setName(me.name);
                setEmail(me.email ?? '');
              }}
            >
              Reset
            </button>
            <button type="submit" className="btn btn-primary" disabled={!canSave}>
              {save.isPending ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>

        <div className="card card-lg">
          <div className="semibold" style={{ marginBottom: 12 }}>
            My Roles
          </div>
          {myRoles.length === 0 ? (
            <div className="small muted">No roles assigned yet</div>
          ) : (
            <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
              {myRoles.map((r) => (
                <RoleTag key={r.id} role={r} />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
