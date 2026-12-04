import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { BulkCreatePeopleInput, CreatePersonInput, Person, Role, SetPersonRolesInput, UpdatePersonInput } from '../../../shared/types';
import { api } from '../../api/client';
import { qk } from '../../api/queries';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { RoleTag, Segmented } from '../../components/ui/bits';
import { EMAIL_RE } from './common';

type Mode = 'single' | 'bulk';

function RoleChecks({ roles, value, onChange }: { roles: Role[]; value: number[]; onChange: (v: number[]) => void }) {
  if (!roles.length) return <div className="muted small">No roles created yet. Create a role first to assign to employees.</div>;
  return (
    <div className="mg-check-list">
      {roles.map((r) => (
        <label key={r.id} className="check-row">
          <input
            type="checkbox"
            checked={value.includes(r.id)}
            onChange={(e) => onChange(e.target.checked ? [...value, r.id] : value.filter((x) => x !== r.id))}
          />
          <RoleTag role={r} />
        </label>
      ))}
    </div>
  );
}

/** Parse bulk lines: "Name" or "Name, email". Returns people or a list of line errors. */
function parseBulk(text: string): { people: { name: string; email: string | null }[]; errors: string[] } {
  const people: { name: string; email: string | null }[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const idx = line.indexOf(',');
    const name = (idx >= 0 ? line.slice(0, idx) : line).trim();
    const email = idx >= 0 ? line.slice(idx + 1).trim() : '';
    if (!name) errors.push(`Line ${i + 1}: name is required`);
    else if (email && !EMAIL_RE.test(email)) errors.push(`Line ${i + 1}: "${email}" is not a valid email`);
    else people.push({ name, email: email || null });
  });
  return { people, errors };
}

/** Add (single or bulk) / Edit person modal. */
export function PersonModal({ person, roles, onClose }: { person: Person | null; roles: Role[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const editing = !!person;
  const [mode, setMode] = useState<Mode>('single');
  const [name, setName] = useState(person?.name ?? '');
  const [email, setEmail] = useState(person?.email ?? '');
  const [isManager, setIsManager] = useState(person?.isManager ?? false);
  const [roleIds, setRoleIds] = useState<number[]>(person?.roleIds ?? []);
  const [bulkText, setBulkText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: qk.people }),
      qc.invalidateQueries({ queryKey: qk.conversations }),
      qc.invalidateQueries({ queryKey: qk.badges }),
    ]);

  const submitSingle = async () => {
    const n = name.trim();
    const em = email.trim();
    if (!n) return setError('Name is required.');
    if (em && !EMAIL_RE.test(em)) return setError('Please enter a valid email address.');
    setError(null);
    setSaving(true);
    try {
      if (!person) {
        const body: CreatePersonInput = { name: n, email: em || null, isManager, roleIds };
        await api.post<Person>('/people', body);
        toast.success(`${n} added`);
      } else {
        const patch: UpdatePersonInput = { name: n, email: em || null };
        await api.patch<Person>(`/people/${person.id}`, patch);
        if (isManager !== person.isManager) {
          await api.post<Person>(`/people/${person.id}/${isManager ? 'promote' : 'demote'}`);
        }
        const before = [...person.roleIds].sort().join(',');
        const after = [...roleIds].sort().join(',');
        if (before !== after) {
          const body: SetPersonRolesInput = { roleIds };
          await api.put<Person>(`/people/${person.id}/roles`, body);
        }
        toast.success(`${n} updated`);
      }
      await refresh();
      onClose();
    } catch (e) {
      toast.error(e);
      await refresh();
    } finally {
      setSaving(false);
    }
  };

  const submitBulk = async () => {
    const { people, errors } = parseBulk(bulkText);
    if (errors.length) return setError(errors.join('\n'));
    if (!people.length) return setError('Enter at least one name.');
    setError(null);
    setSaving(true);
    try {
      const body: BulkCreatePeopleInput = { people: people.map((p) => ({ ...p, isManager: false, roleIds })) };
      const created = await api.post<Person[]>('/people/bulk', body);
      toast.success(`Added ${created.length} ${created.length === 1 ? 'person' : 'people'}`);
      await refresh();
      onClose();
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
    }
  };

  const bulkCount = mode === 'bulk' ? parseBulk(bulkText).people.length : 0;

  return (
    <Modal
      open
      onClose={onClose}
      title={editing ? 'Edit Person' : 'Add Person'}
      width={540}
      footer={
        <>
          <button className="btn btn-grey" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={saving} onClick={mode === 'bulk' && !editing ? submitBulk : submitSingle}>
            {saving ? 'Saving...' : editing ? 'Save Changes' : mode === 'bulk' ? (bulkCount ? `Add ${bulkCount} ${bulkCount === 1 ? 'Person' : 'People'}` : 'Add People') : 'Add Person'}
          </button>
        </>
      }
    >
      {!editing && (
        <div className="field">
          <Segmented<Mode>
            value={mode}
            onChange={(m) => {
              setMode(m);
              setError(null);
            }}
            options={[
              { value: 'single', label: 'Single' },
              { value: 'bulk', label: 'Bulk add' },
            ]}
          />
        </div>
      )}

      {mode === 'single' || editing ? (
        <>
          <div className="field">
            <label className="label" htmlFor="mg-person-name">
              Name *
            </label>
            <input id="mg-person-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Full name" autoFocus />
          </div>
          <div className="field">
            <label className="label" htmlFor="mg-person-email">
              Email (optional)
            </label>
            <input
              id="mg-person-email"
              className="input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
            />
          </div>
          <div className="field">
            <label className="check-row" style={{ padding: '4px 0' }}>
              <input type="checkbox" checked={isManager} onChange={(e) => setIsManager(e.target.checked)} />
              <span>
                <span className="semibold">Manager</span>
                <span className="muted"> — can build schedules and approve requests</span>
              </span>
            </label>
          </div>
        </>
      ) : (
        <div className="field">
          <label className="label" htmlFor="mg-bulk">
            People (one per line)
          </label>
          <textarea
            id="mg-bulk"
            className="textarea"
            rows={7}
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            placeholder={'Jamie Fox\nTaylor Kim, taylor@example.com'}
            autoFocus
          />
          <div className="help">Enter one name per line, or "Name, email" per line.</div>
        </div>
      )}

      <div className="field">
        <label className="label">{mode === 'bulk' && !editing ? 'Roles (applied to everyone)' : 'Roles'}</label>
        <RoleChecks roles={roles} value={roleIds} onChange={setRoleIds} />
      </div>

      {error && (
        <div className="error-text" style={{ whiteSpace: 'pre-line' }}>
          {error}
        </div>
      )}
    </Modal>
  );
}
