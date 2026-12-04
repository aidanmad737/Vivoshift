import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Check, Loader2, Minus, Plus, Trash2 } from 'lucide-react';
import type { PresetRoleRequirement, PresetShift, PresetTemplate, PutPresetInput, Role } from '../../shared/types';
import { api } from '../api/client';
import { qk, rolesById as toRolesById, useRoles } from '../api/queries';
import { clockLabel, DAY_NAMES, hours1, MON_FIRST } from '../lib/time';
import { ColorDot, DayChips, RoleTag, Spinner } from '../components/ui/bits';
import { Modal } from '../components/ui/Modal';
import { TimePicker } from '../components/ui/TimePicker';
import { useConfirm } from '../components/ui/Confirm';
import { useToast } from '../components/ui/Toast';
import { toMinutes } from './components/common';
import './manager.css';

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

const monIndex = (dow: number) => MON_FIRST.indexOf(dow);

function sortPresets(list: PresetShift[]): PresetShift[] {
  return [...list].sort((a, b) => monIndex(a.dayOfWeek) - monIndex(b.dayOfWeek) || a.startTime.localeCompare(b.startTime));
}

interface EditorState {
  mode: 'create' | 'edit';
  /** Only for edit. */
  preset?: PresetShift;
  days: number[];
}

export function PresetPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const rolesQ = useRoles();
  const roles = rolesQ.data ?? [];
  const rolesMap = useMemo(() => toRolesById(rolesQ.data), [rolesQ.data]);
  const presetQ = useQuery({ queryKey: qk.preset, queryFn: () => api.get<PresetTemplate>('/preset') });

  const [shifts, setShifts] = useState<PresetShift[] | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [editor, setEditor] = useState<EditorState | null>(null);

  // Save queue: at most one PUT in flight; the latest state is always the one saved last.
  const latestRef = useRef<PresetShift[] | null>(null);
  const lastSavedRef = useRef<PresetShift[]>([]);
  const inFlightRef = useRef(false);
  const pendingRef = useRef(false);

  // Adopt server data whenever we have no unsaved local edits.
  useEffect(() => {
    if (!presetQ.data) return;
    if (inFlightRef.current || pendingRef.current) return;
    const server = sortPresets(presetQ.data.data.shifts ?? []);
    lastSavedRef.current = server;
    latestRef.current = server;
    setShifts(server);
  }, [presetQ.data]);

  const flush = useCallback(async () => {
    if (inFlightRef.current) {
      pendingRef.current = true;
      return;
    }
    inFlightRef.current = true;
    setSaveState('saving');
    let failed = false;
    do {
      pendingRef.current = false;
      const toSave = latestRef.current ?? [];
      try {
        const body: PutPresetInput = { data: { shifts: toSave } };
        const res = await api.put<PresetTemplate>('/preset', body);
        lastSavedRef.current = toSave;
        if (!pendingRef.current) qc.setQueryData(qk.preset, res);
      } catch (e) {
        failed = true;
        pendingRef.current = false;
        toast.error(e, 'Could not save the template');
        // Roll back to the last state the server accepted.
        latestRef.current = lastSavedRef.current;
        setShifts(lastSavedRef.current);
      }
    } while (pendingRef.current);
    inFlightRef.current = false;
    setSaveState(failed ? 'error' : 'saved');
  }, [qc, toast]);

  const commit = useCallback(
    (next: PresetShift[]) => {
      const sorted = sortPresets(next);
      latestRef.current = sorted;
      setShifts(sorted);
      void flush();
    },
    [flush],
  );

  const list = shifts ?? [];
  const hasValidRoles = (p: PresetShift) => p.roles.some((r) => r.count > 0 && rolesMap.has(r.roleId));
  const brokenCount = list.filter((p) => !hasValidRoles(p)).length;

  const onDelete = async (p: PresetShift) => {
    const { confirmed } = await confirm({
      title: 'Delete Preset Shift',
      message: `Delete the ${DAY_NAMES[p.dayOfWeek]} ${clockLabel(p.startTime)} - ${clockLabel(p.endTime)} preset shift?`,
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    commit(list.filter((x) => x.id !== p.id));
  };

  const onClear = async () => {
    const { confirmed } = await confirm({
      title: 'Clear Template',
      message: 'Are you sure you want to remove every preset shift from the template? This action cannot be undone.',
      confirmText: 'Clear Template',
    });
    if (!confirmed) return;
    commit([]);
  };

  const onSave = (result: PresetShift[], replaceId?: string) => {
    if (replaceId) commit(list.map((x) => (x.id === replaceId ? result[0] : x)));
    else commit([...list, ...result]);
    setEditor(null);
  };

  if (presetQ.isLoading || shifts === null) {
    if (presetQ.error) {
      return (
        <div className="page">
          <div className="error-text">Could not load the preset template: {(presetQ.error as Error).message}</div>
        </div>
      );
    }
    return <Spinner />;
  }

  return (
    <div className="page">
      <div className="page-header">
        <div style={{ minWidth: 0, flex: '1 1 320px' }}>
          <div className="page-title">Preset Schedule Template</div>
          <div className="page-subtitle">Create a staffing roadmap to plan how many employees and roles you need for each shift</div>
        </div>
        <div className="mg-header-actions">
          <SavedIndicator state={saveState} />
          {list.length > 0 && (
            <button className="btn btn-danger" onClick={onClear}>
              <Trash2 size={16} /> Clear Template
            </button>
          )}
        </div>
      </div>

      {rolesQ.data && brokenCount > 0 && (
        <div className="warn-box" style={{ marginBottom: 16 }}>
          {brokenCount} preset shift(s) have no staffing requirements because their roles were deleted. Edit or delete them so the
          template can be saved.
        </div>
      )}

      <div className="mg-preset-scroll">
        <div className="mg-preset-cols">
          {MON_FIRST.map((dow) => {
            const dayShifts = list.filter((s) => s.dayOfWeek === dow);
            return (
              <div key={dow} className="mg-preset-col">
                <div className="mg-preset-col-head">
                  <span>{DAY_NAMES[dow]}</span>
                  <button
                    className="mg-preset-add"
                    onClick={() => setEditor({ mode: 'create', days: [dow] })}
                    aria-label={`Add preset shift on ${DAY_NAMES[dow]}`}
                    title="Add preset shift"
                  >
                    <Plus size={16} />
                  </button>
                </div>
                {dayShifts.length === 0 && <div className="mg-preset-empty">No shifts</div>}
                {dayShifts.map((p) => (
                  <PresetCard key={p.id} preset={p} rolesMap={rolesMap} broken={!!rolesQ.data && !hasValidRoles(p)} onOpen={() => setEditor({ mode: 'edit', preset: p, days: [p.dayOfWeek] })} onDelete={() => onDelete(p)} />
                ))}
              </div>
            );
          })}
        </div>
      </div>

      {editor && <PresetEditor key={editor.preset?.id ?? 'new'} state={editor} roles={roles} onClose={() => setEditor(null)} onSave={onSave} />}
    </div>
  );
}

function SavedIndicator({ state }: { state: SaveState }) {
  if (state === 'saving')
    return (
      <span className="mg-saved">
        <Loader2 size={14} className="mg-spin" style={{ animation: 'spin 0.8s linear infinite' }} /> Saving...
      </span>
    );
  if (state === 'saved')
    return (
      <span className="mg-saved ok">
        <Check size={14} /> Saved
      </span>
    );
  if (state === 'error')
    return (
      <span className="mg-saved err">
        <AlertCircle size={14} /> Not saved
      </span>
    );
  return <span className="mg-saved" />;
}

function PresetCard({ preset, rolesMap, broken, onOpen, onDelete }: { preset: PresetShift; rolesMap: Map<number, Role>; broken: boolean; onOpen: () => void; onDelete: () => void }) {
  return (
    <div
      className="mg-preset-card"
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="mg-preset-card-top">
        <div style={{ minWidth: 0 }}>
          <div className="mg-preset-time">
            {clockLabel(preset.startTime)} - {clockLabel(preset.endTime)}
          </div>
          <div className="mg-preset-hours">{hours1(preset.durationHours)}h</div>
        </div>
        <button
          className="icon-btn danger mg-preset-trash"
          aria-label="Delete preset shift"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
        >
          <Trash2 size={15} />
        </button>
      </div>
      {preset.description && <div className="mg-preset-desc">{preset.description}</div>}
      <div className="mg-preset-tags">
        {preset.roles
          .filter((r) => r.count > 0)
          .map((r) => {
            const role = rolesMap.get(r.roleId);
            if (!role) return null;
            return <RoleTag key={r.roleId} role={role} label={`${r.count} - ${role.name}`} />;
          })}
        {broken && (
          <span className="grey-tag" style={{ color: '#B45309', background: '#FFFBEB' }}>
            No roles set
          </span>
        )}
      </div>
    </div>
  );
}

function PresetEditor({
  state,
  roles,
  onClose,
  onSave,
}: {
  state: EditorState;
  roles: Role[];
  onClose: () => void;
  onSave: (result: PresetShift[], replaceId?: string) => void;
}) {
  const editing = state.mode === 'edit' && state.preset;
  const [start, setStart] = useState(state.preset?.startTime ?? '09:00');
  const [end, setEnd] = useState(state.preset?.endTime ?? '17:00');
  const [days, setDays] = useState<number[]>(state.days);
  const [description, setDescription] = useState(state.preset?.description ?? '');
  const [counts, setCounts] = useState<Record<number, number>>(() => {
    const c: Record<number, number> = {};
    for (const r of state.preset?.roles ?? []) c[r.roleId] = r.count;
    return c;
  });
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  /** Validation errors show inline and as a toast; changing a related field clears the inline message. */
  const fail = (message: string) => {
    setError(message);
    toast.error(message);
  };
  const changeStart = (v: string) => {
    setStart(v);
    setError(null);
  };
  const changeEnd = (v: string) => {
    setEnd(v);
    setError(null);
  };
  const changeDays = (v: number[]) => {
    setDays(v);
    setError(null);
  };

  const title = editing
    ? `Edit Preset Shift - ${DAY_NAMES[state.preset!.dayOfWeek]}`
    : days.length === 0
      ? 'Create Preset Shift'
      : days.length === 1
        ? `Create Preset Shift - ${DAY_NAMES[days[0]]}`
        : `Create Preset Shift - ${days.length} Days`;

  const startMin = toMinutes(start);
  const endMin = toMinutes(end);
  const duration = Math.round(((endMin - startMin) / 60) * 100) / 100;

  const setCount = (roleId: number, n: number) => {
    setCounts((c) => ({ ...c, [roleId]: Math.max(0, n) }));
    setError(null);
  };

  const submit = () => {
    if (endMin <= startMin) return fail('End time must be after start time (overnight preset shifts are not supported).');
    if (!editing && days.length === 0) return fail('Please select at least one day of the week.');
    const roleIdsKnown = new Set(roles.map((r) => r.id));
    // Keep the existing requirement order (the scheduler fills roles in order), then append new roles.
    const order: number[] = [];
    for (const r of state.preset?.roles ?? []) if (roleIdsKnown.has(r.roleId)) order.push(r.roleId);
    for (const r of roles) if (!order.includes(r.id)) order.push(r.id);
    const reqs: PresetRoleRequirement[] = order.map((roleId) => ({ roleId, count: counts[roleId] ?? 0 })).filter((r) => r.count > 0);
    if (reqs.length === 0) return fail('Please set at least one role with a count greater than 0.');
    setError(null);
    const base = { startTime: start, endTime: end, durationHours: duration, roles: reqs, ...(description.trim() ? { description: description.trim() } : {}) };
    if (editing) {
      onSave([{ id: state.preset!.id, dayOfWeek: state.preset!.dayOfWeek, ...base }], state.preset!.id);
    } else {
      const ordered = MON_FIRST.filter((d) => days.includes(d));
      onSave(ordered.map((dayOfWeek) => ({ id: crypto.randomUUID(), dayOfWeek, ...base })));
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      width={600}
      footer={
        <>
          <button className="btn btn-grey" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={roles.length === 0}>
            {editing ? 'Save Changes' : 'Create'}
          </button>
        </>
      }
    >
      <div className="mg-two field">
        <div>
          <label className="label">Start Time</label>
          <TimePicker value={start} onChange={changeStart} ariaLabel="Start time" />
        </div>
        <div>
          <label className="label">End Time</label>
          <TimePicker value={end} onChange={changeEnd} ariaLabel="End time" />
        </div>
      </div>
      <div className="help" style={{ marginTop: -8, marginBottom: 16 }}>
        {endMin > startMin ? `Duration: ${hours1(duration)} hours` : 'End time must be after start time'}
      </div>

      {!editing && (
        <div className="field">
          <label className="label">Days of Week</label>
          <DayChips value={days} onChange={changeDays} />
        </div>
      )}

      <div className="field">
        <label className="label">Description (optional)</label>
        <textarea className="textarea" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g., Lunch rush" />
      </div>

      <div className="field">
        <label className="label" style={{ marginBottom: 2 }}>
          Staffing Requirements
        </label>
        <div className="help" style={{ marginTop: 0, marginBottom: 8 }}>
          Set how many employees of each role you need for this shift
        </div>
        {roles.length === 0 ? (
          <div className="info-box">No roles available. Create roles on the Roles page first.</div>
        ) : (
          <div className="mg-req-list">
            {roles.map((r) => {
              const n = counts[r.id] ?? 0;
              return (
                <div key={r.id} className="mg-req-row">
                  <ColorDot color={r.color} size={12} />
                  <span className="mg-req-name">{r.name}</span>
                  <span className="mg-stepper">
                    <button type="button" onClick={() => setCount(r.id, n - 1)} disabled={n <= 0} aria-label={`Fewer ${r.name}`}>
                      <Minus size={14} />
                    </button>
                    <span>{n}</span>
                    <button type="button" onClick={() => setCount(r.id, n + 1)} disabled={n >= 99} aria-label={`More ${r.name}`}>
                      <Plus size={14} />
                    </button>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {error && <div className="error-text">{error}</div>}
    </Modal>
  );
}
