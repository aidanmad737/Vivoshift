import { useMemo, useState, type KeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Plus, Search, X } from 'lucide-react';
import type { CreateRoleInput, Person, Role, SetRolePeopleInput, UpdateRoleInput } from '../../../shared/types';
import { api, errorMessage } from '../../api/client';
import { qk } from '../../api/queries';
import { ROLE_PRESET_COLORS, ROLE_QUICK_SWATCHES } from '../../lib/colors';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { RoleTag } from '../../components/ui/bits';

/** Tailwind 500 / 600 / 700 for the main hues. */
const TAILWIND: { hue: string; shades: [string, string, string] }[] = [
  { hue: 'Red', shades: ['#EF4444', '#DC2626', '#B91C1C'] },
  { hue: 'Orange', shades: ['#F97316', '#EA580C', '#C2410C'] },
  { hue: 'Amber', shades: ['#F59E0B', '#D97706', '#B45309'] },
  { hue: 'Yellow', shades: ['#EAB308', '#CA8A04', '#A16207'] },
  { hue: 'Lime', shades: ['#84CC16', '#65A30D', '#4D7C0F'] },
  { hue: 'Green', shades: ['#22C55E', '#16A34A', '#15803D'] },
  { hue: 'Emerald', shades: ['#10B981', '#059669', '#047857'] },
  { hue: 'Teal', shades: ['#14B8A6', '#0D9488', '#0F766E'] },
  { hue: 'Cyan', shades: ['#06B6D4', '#0891B2', '#0E7490'] },
  { hue: 'Sky', shades: ['#0EA5E9', '#0284C7', '#0369A1'] },
  { hue: 'Blue', shades: ['#3B82F6', '#2563EB', '#1D4ED8'] },
  { hue: 'Indigo', shades: ['#6366F1', '#4F46E5', '#4338CA'] },
  { hue: 'Violet', shades: ['#8B5CF6', '#7C3AED', '#6D28D9'] },
  { hue: 'Purple', shades: ['#A855F7', '#9333EA', '#7E22CE'] },
  { hue: 'Fuchsia', shades: ['#D946EF', '#C026D3', '#A21CAF'] },
  { hue: 'Pink', shades: ['#EC4899', '#DB2777', '#BE185D'] },
  { hue: 'Rose', shades: ['#F43F5E', '#E11D48', '#BE123C'] },
  { hue: 'Slate', shades: ['#64748B', '#475569', '#334155'] },
  { hue: 'Gray', shades: ['#6B7280', '#4B5563', '#374151'] },
];

const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
const same = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();

/** Create / Edit role. In Edit, "Assign Employees" applies immediately via PUT /roles/:id/people. */
export function RoleModal({ role, people, onClose }: { role: Role | null; people: Person[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(role?.name ?? '');
  const [color, setColor] = useState(role?.color ?? ROLE_QUICK_SWATCHES[0]);
  const [hexText, setHexText] = useState(role?.color ?? ROLE_QUICK_SWATCHES[0]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [tasks, setTasks] = useState<string[]>(role?.tasks ?? []);
  const [taskInput, setTaskInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Assign employees (edit only)
  const [search, setSearch] = useState('');
  const [assigned, setAssigned] = useState<Set<string>>(() => new Set(role ? people.filter((p) => p.roleIds.includes(role.id)).map((p) => p.id) : []));
  const [assigning, setAssigning] = useState(false);

  /** Errors show inline and as a toast; editing the related field clears the inline message. */
  const fail = (message: string) => {
    setError(message);
    toast.error(message);
  };

  const pickColor = (c: string) => {
    setColor(c.toUpperCase());
    setHexText(c.toUpperCase());
    setError(null);
  };

  const addTask = () => {
    const t = taskInput.trim();
    if (!t) return;
    if (!tasks.some((x) => x.toLowerCase() === t.toLowerCase())) setTasks([...tasks, t]);
    setTaskInput('');
  };
  const onTaskKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addTask();
    }
  };

  const filteredPeople = useMemo(() => {
    const q = search.trim().toLowerCase();
    const sorted = [...people].sort((a, b) => a.name.localeCompare(b.name));
    if (!q) return sorted;
    return sorted.filter((p) => p.name.toLowerCase().includes(q) || (p.email ?? '').toLowerCase().includes(q));
  }, [people, search]);

  const toggleAssign = async (personId: string, on: boolean) => {
    if (!role) return;
    const prev = assigned;
    const next = new Set(assigned);
    if (on) next.add(personId);
    else next.delete(personId);
    setAssigned(next);
    setAssigning(true);
    try {
      const body: SetRolePeopleInput = { personIds: [...next] };
      const updated = await api.put<Person[]>(`/roles/${role.id}/people`, body);
      qc.setQueryData(qk.people, updated);
    } catch (e) {
      setAssigned(prev);
      toast.error(e);
    } finally {
      setAssigning(false);
      void qc.invalidateQueries({ queryKey: qk.people });
    }
  };

  const save = async () => {
    const n = name.trim();
    if (!n) return fail('Role name is required.');
    if (n.length > 100) return fail('Role name must be 100 characters or fewer.');
    if (!HEX_RE.test(color)) return fail('Please choose a valid color.');
    // Include a task still sitting in the input.
    let finalTasks = tasks;
    const pendingTask = taskInput.trim();
    if (pendingTask && !tasks.some((x) => x.toLowerCase() === pendingTask.toLowerCase())) finalTasks = [...tasks, pendingTask];
    setError(null);
    setSaving(true);
    try {
      if (role) {
        const body: UpdateRoleInput = { name: n, color, tasks: finalTasks };
        await api.patch<Role>(`/roles/${role.id}`, body);
        toast.success('Role updated');
      } else {
        const body: CreateRoleInput = { name: n, color, tasks: finalTasks };
        await api.post<Role>('/roles', body);
        toast.success('Role created');
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: qk.roles }),
        qc.invalidateQueries({ queryKey: qk.people }),
        qc.invalidateQueries({ queryKey: qk.shifts }),
      ]);
      onClose();
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={role ? 'Edit Role' : 'Create Role'}
      width={600}
      footer={
        <>
          <button className="btn btn-grey" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={saving}>
            {saving ? 'Saving...' : role ? 'Save Changes' : 'Create Role'}
          </button>
        </>
      }
    >
      <div className="field">
        <label className="label" htmlFor="mg-role-name">
          Role Name
        </label>
        <input
          id="mg-role-name"
          className="input"
          value={name}
          maxLength={100}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
          placeholder="Enter role name (e.g., Server, Cook)"
          autoFocus
        />
      </div>

      <div className="field">
        <label className="label">Role Color</label>
        <div className="mg-color-preview">
          <span className="mg-color-circle" style={{ background: HEX_RE.test(color) ? color : '#FFFFFF' }} />
          <input
            className="input input-sm"
            style={{ width: 110, fontFamily: 'var(--mono)' }}
            value={hexText}
            aria-label="Hex color"
            onChange={(e) => {
              let v = e.target.value.trim();
              if (v && !v.startsWith('#')) v = `#${v}`;
              setHexText(v);
              setError(null);
              if (HEX_RE.test(v)) setColor(v.toUpperCase());
            }}
          />
          <RoleTag role={{ name: name.trim() || 'Preview', color: HEX_RE.test(color) ? color : '#9CA3AF' }} />
        </div>
        <div className="mg-swatches">
          {ROLE_QUICK_SWATCHES.map((c) => (
            <button
              key={c}
              type="button"
              className={`mg-swatch ${same(c, color) ? 'sel' : ''}`}
              style={{ background: c }}
              onClick={() => pickColor(c)}
              aria-label={`Color ${c}`}
            >
              {same(c, color) && <Check size={16} />}
            </button>
          ))}
          <button
            type="button"
            className="mg-swatch mg-swatch-plus"
            onClick={() => setPickerOpen((o) => !o)}
            aria-label="More colors"
            aria-expanded={pickerOpen}
          >
            {pickerOpen ? <X size={16} /> : <Plus size={16} />}
          </button>
        </div>
        {pickerOpen && (
          <div className="mg-picker">
            <div className="mg-picker-label">Presets</div>
            <div className="mg-picker-presets">
              {ROLE_PRESET_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`mg-picker-cell ${same(c, color) ? 'sel' : ''}`}
                  style={{ background: c }}
                  onClick={() => pickColor(c)}
                  title={c}
                  aria-label={`Color ${c}`}
                />
              ))}
            </div>
            <div className="mg-picker-label">Tailwind 500 / 600 / 700</div>
            <div className="mg-picker-tw">
              {TAILWIND.flatMap((h) =>
                h.shades.map((c, i) => (
                  <button
                    key={c}
                    type="button"
                    className={`mg-picker-cell ${same(c, color) ? 'sel' : ''}`}
                    style={{ background: c }}
                    onClick={() => pickColor(c)}
                    title={`${h.hue} ${['500', '600', '700'][i]} (${c})`}
                    aria-label={`${h.hue} ${['500', '600', '700'][i]}`}
                  />
                )),
              )}
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              <span className="mg-picker-label" style={{ margin: 0 }}>
                Custom
              </span>
              <input type="color" value={HEX_RE.test(color) ? color.toLowerCase() : '#3b82f6'} onChange={(e) => pickColor(e.target.value)} aria-label="Custom color" />
            </div>
          </div>
        )}
      </div>

      <div className="field">
        <label className="label" htmlFor="mg-role-task">
          Tasks
        </label>
        <div className="row">
          <input
            id="mg-role-task"
            className="input"
            value={taskInput}
            onChange={(e) => setTaskInput(e.target.value)}
            onKeyDown={onTaskKey}
            placeholder="Enter a task (e.g., Take orders, Clean tables)"
          />
          <button type="button" className="btn btn-secondary" style={{ minHeight: 44 }} onClick={addTask} disabled={!taskInput.trim()}>
            Add
          </button>
        </div>
        {tasks.length > 0 && (
          <div className="mg-task-chips" style={{ marginTop: 10 }}>
            {tasks.map((t) => (
              <span key={t} className="mg-task-chip">
                {t}
                <button type="button" onClick={() => setTasks(tasks.filter((x) => x !== t))} aria-label={`Remove task ${t}`}>
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {role && (
        <div className="field">
          <label className="label">
            Assign Employees <span className="muted xsmall">({assigned.size} assigned)</span>
          </label>
          <div style={{ position: 'relative', marginBottom: 8 }}>
            <Search size={16} color="#9CA3AF" style={{ position: 'absolute', left: 12, top: 14 }} />
            <input className="input" style={{ paddingLeft: 36 }} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search people..." />
          </div>
          <div className="mg-check-list">
            {filteredPeople.length === 0 && <div className="muted small" style={{ padding: 8 }}>No people found</div>}
            {filteredPeople.map((p) => (
              <label key={p.id} className="check-row">
                <input type="checkbox" checked={assigned.has(p.id)} disabled={assigning} onChange={(e) => toggleAssign(p.id, e.target.checked)} />
                <span style={{ flex: 1 }}>{p.name}</span>
                {p.email && <span className="muted xsmall">{p.email}</span>}
              </label>
            ))}
          </div>
        </div>
      )}

      {error && <div className="error-text">{error}</div>}
    </Modal>
  );
}
