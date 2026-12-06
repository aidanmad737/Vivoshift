import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ChevronDown, ChevronLeft, ChevronRight, Copy, Cpu, Download, Printer, SquareCheck, Trash2, X } from 'lucide-react';
import { ApiError, api } from '../api/client';
import { qk, useOrg } from '../api/queries';
import { useConfirm } from '../components/ui/Confirm';
import { useToast } from '../components/ui/Toast';
import { Dropdown, EmptyState, Segmented, Spinner } from '../components/ui/bits';
import { useIsMobile } from '../lib/useIsMobile';
import { dateKey, fmtTime, parseDateKey, shiftEnd, shiftStart, shortName, weekLabel, weekStart, type Dayjs } from '../lib/time';
import type {
  BulkDeleteShiftsResult,
  ClearWeekResult,
  CreateShiftsInput,
  CreateShiftsResult,
  Shift,
  ShiftInput,
  UpdateShiftInput,
} from '../../shared/types';
import {
  ScheduleContext,
  type CreatePrefill,
  type HoverTarget,
  type ScheduleCtx,
  type ScheduleViewMode,
  type ShiftMove,
} from './ScheduleContext';
import { DailyView } from './views/DailyView';
import { GridView } from './views/GridView';
import { WeeklyView } from './views/WeeklyView';
import { DayDetailView } from './views/DayDetailView';
import { useScheduleData } from './useScheduleData';
import { revertEntry, undoStack, type UndoFields } from './undo';
import { printSchedule, shiftsInWeek } from './print';
import { downloadScheduleCsv } from './csv';
import { bulkErrorMessage, useConflictModal, withConflictOverride } from './modals/ConflictModal';
import { CreateShiftModal } from './modals/CreateShiftModal';
import { EditShiftModal } from './modals/EditShiftModal';
import { SelectShiftModal } from './modals/SelectShiftModal';
import { AutoScheduleModal } from './modals/AutoScheduleModal';
import { RoleSelect } from './modals/RoleSelect';
import './schedule-core.css';

const VIEW_KEY = 'scheduleViewMode';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function readViewMode(): ScheduleViewMode {
  const v = localStorage.getItem(VIEW_KEY);
  return v === 'grid' || v === 'weekly' || v === 'daily' ? v : 'daily';
}

function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
}

/** The manager Schedule screen: top bar, toolbar, the selected view, and every schedule modal/action. */
export function SchedulePage() {
  const isMobile = useIsMobile();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const orgQ = useOrg();
  const { ask, element: conflictElement } = useConflictModal();

  // ---- Week (URL ?week=YYYY-MM-DD) ----
  const [params, setParams] = useSearchParams();
  const weekParam = params.get('week');
  const ws = useMemo(() => {
    if (weekParam && DATE_RE.test(weekParam)) {
      const d = parseDateKey(weekParam);
      if (d.isValid()) return weekStart(d);
    }
    return weekStart(new Date());
  }, [weekParam]);

  // ---- View mode (desktop only; mobile always uses Daily) ----
  const [viewMode, setViewModeState] = useState<ScheduleViewMode>(readViewMode);
  const effectiveView: ScheduleViewMode = isMobile ? 'daily' : viewMode;
  const [dayDetailDate, setDayDetailDate] = useState<string | null>(null);

  const setViewMode = (v: ScheduleViewMode) => {
    setViewModeState(v);
    localStorage.setItem(VIEW_KEY, v);
    if (v !== 'daily') setDayDetailDate(null);
  };

  const goToWeek = (monday: Dayjs) => {
    setDayDetailDate(null);
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        p.set('week', dateKey(monday));
        return p;
      },
      { replace: true },
    );
  };

  // ---- Data ----
  const data = useScheduleData(ws);
  const [roleFilter, setRoleFilter] = useState<number | null>(null);
  const activeRoleFilter = roleFilter != null && data.rolesById.has(roleFilter) ? roleFilter : null;
  const filteredShifts = useMemo(
    () => (activeRoleFilter == null ? data.shifts : data.shifts.filter((s) => s.roleId === activeRoleFilter)),
    [data.shifts, activeRoleFilter],
  );

  // ---- Selection / clipboard / focus ----
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [clipboard, setClipboard] = useState<Shift | null>(null);
  const [focusedShiftId, setFocusedShiftId] = useState<string | null>(null);
  const hoverRef = useRef<HoverTarget>(null);

  // ---- Modals ----
  const [createState, setCreateState] = useState<{ key: number; prefill: CreatePrefill } | null>(null);
  const [editShift, setEditShift] = useState<Shift | null>(null);
  const [selectList, setSelectList] = useState<Shift[] | null>(null);
  const [autoOpen, setAutoOpen] = useState(false);
  const [autoConflicts, setAutoConflicts] = useState<string[] | null>(null);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: qk.shifts });
    qc.invalidateQueries({ queryKey: qk.badges });
    qc.invalidateQueries({ queryKey: qk.notifications });
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds(new Set());
  };

  const toggleSelectMode = () => {
    if (selectMode) exitSelectMode();
    else {
      setClipboard(null);
      setSelectMode(true);
    }
  };

  const toggleSelected = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const copyShift = (shift: Shift) => {
    if (selectMode) return;
    setClipboard(shift);
  };

  // ---- Mutations ----

  /** Create one shift (paste / quick entry) with soft-conflict handling. Resolves true when created. */
  const createOne = async (input: ShiftInput): Promise<boolean> => {
    try {
      const res = await withConflictOverride(ask, [{ start: input.startTime, durationHours: input.durationHours }], (override) => {
        const body: CreateShiftsInput = { shifts: [input], ...(override ? { overrideConflicts: true } : {}) };
        return api.post<CreateShiftsResult>('/shifts', body);
      });
      if (!res) return false;
      if (res.created.length) undoStack.push({ kind: 'create', ids: res.created.map((s) => s.id) });
      if (res.errors.length) {
        toast.error(res.errors.map((e) => e.message).join('\n'));
        return res.created.length > 0;
      }
      return true;
    } catch (e) {
      toast.error(bulkErrorMessage(e));
      return false;
    } finally {
      invalidate();
    }
  };

  const pasteAt = async (t: Exclude<HoverTarget, null>) => {
    const src = clipboard;
    if (!src || selectMode) return;
    const srcStart = shiftStart(src);
    let start: Dayjs;
    let personId = src.personId;
    if (t.kind === 'hour') {
      start = parseDateKey(t.date).hour(t.hour).minute(0).second(0).millisecond(0);
    } else {
      start = parseDateKey(t.date).hour(srcStart.hour()).minute(srcStart.minute()).second(0).millisecond(0);
      if (t.kind === 'cell') personId = t.personId;
    }
    const ok = await createOne({
      personId,
      startTime: start.toISOString(),
      durationHours: src.durationHours,
      description: src.description,
      roleId: src.roleId,
    });
    if (ok) toast.success('Shift pasted');
  };

  const createQuick = async (personId: string, date: string, startMinute: number, durationHours: number) => {
    // Set the wall-clock time (adding minutes from midnight would be off by an hour on DST days).
    const start = parseDateKey(date).hour(Math.floor(startMinute / 60)).minute(startMinute % 60);
    await createOne({ personId, startTime: start.toISOString(), durationHours, description: null, roleId: null });
  };

  const moveShifts = async (moves: ShiftMove[]) => {
    const real = moves.filter(
      (m) => shiftStart(m.shift).valueOf() !== m.newStart.valueOf() || (m.newPersonId != null && m.newPersonId !== m.shift.personId),
    );
    if (!real.length) return;

    // Optimistic update across every loaded shifts query.
    await qc.cancelQueries({ queryKey: qk.shifts });
    const snapshot = qc.getQueriesData<Shift[]>({ queryKey: qk.shifts });
    const patchById = new Map(
      real.map((m) => [m.shift.id, { startTime: m.newStart.toISOString(), personId: m.newPersonId ?? m.shift.personId }]),
    );
    qc.setQueriesData<Shift[]>({ queryKey: qk.shifts }, (old) =>
      old?.map((s) => {
        const p = patchById.get(s.id);
        return p ? { ...s, ...p } : s;
      }),
    );
    const rollback = () => snapshot.forEach(([key, value]) => qc.setQueryData(key, value));

    const applied: { id: string; prev: UndoFields }[] = [];
    const revertApplied = async () => {
      for (const a of [...applied].reverse()) {
        try {
          await api.patch<Shift>(`/shifts/${a.id}`, { ...a.prev, overrideConflicts: true, silent: true } satisfies UpdateShiftInput);
        } catch {
          // Best effort; the refetch below shows the real state.
        }
      }
    };

    let override = false;
    try {
      for (const m of real) {
        const body: UpdateShiftInput = { startTime: m.newStart.toISOString() };
        const prev: UndoFields = { startTime: m.shift.startTime };
        if (m.newPersonId != null && m.newPersonId !== m.shift.personId) {
          body.personId = m.newPersonId;
          prev.personId = m.shift.personId;
        }
        const patch = (ov: boolean) => api.patch<Shift>(`/shifts/${m.shift.id}`, ov ? { ...body, overrideConflicts: true } : body);
        if (override) {
          await patch(true);
        } else {
          try {
            await patch(false);
          } catch (e) {
            if (!(e instanceof ApiError && e.isSoftConflict)) throw e;
            const ok = await ask({
              conflicts: e.conflicts,
              shifts: real.map((x) => ({ start: x.newStart, durationHours: x.shift.durationHours })),
            });
            if (!ok) {
              await revertApplied();
              rollback();
              return;
            }
            override = true;
            await patch(true);
          }
        }
        applied.push({ id: m.shift.id, prev });
      }
      undoStack.push({ kind: 'update', changes: applied });
    } catch (e) {
      await revertApplied();
      rollback();
      toast.error(e);
    } finally {
      invalidate();
    }
  };

  /** Confirm + delete one shift. Resolves true when deleted. */
  const confirmAndDelete = async (shift: Shift): Promise<boolean> => {
    const { confirmed } = await confirm({
      title: 'Delete Shift',
      message: 'Are you sure you want to delete this shift? This action cannot be undone.',
      confirmText: 'Delete',
    });
    if (!confirmed) return false;
    try {
      const deleted = await api.del<Shift>(`/shifts/${shift.id}`);
      undoStack.push({ kind: 'delete', shifts: [deleted ?? shift] });
      toast.success('Shift deleted successfully');
      if (focusedShiftId === shift.id) setFocusedShiftId(null);
      return true;
    } catch (e) {
      toast.error(e);
      return false;
    } finally {
      invalidate();
    }
  };

  const deleteShift = async (shift: Shift) => {
    await confirmAndDelete(shift);
  };

  const bulkDelete = async () => {
    const ids = [...selectedIds];
    if (!ids.length) return;
    const { confirmed } = await confirm({
      title: 'Delete Shifts',
      message: `Are you sure you want to delete ${ids.length} shift(s)? This action cannot be undone.`,
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    try {
      const res = await api.post<BulkDeleteShiftsResult>('/shifts/bulk-delete', { ids });
      undoStack.push({ kind: 'delete', shifts: res.deleted });
      toast.success(`Successfully deleted ${res.deleted.length} shifts`);
      exitSelectMode();
    } catch (e) {
      toast.error(e);
    } finally {
      invalidate();
    }
  };

  const clearWeek = async () => {
    if (!shiftsInWeek(data.shifts, ws).length) {
      toast.info('There are no shifts to clear for the selected week.', 'No Shifts');
      return;
    }
    const { confirmed } = await confirm({
      title: 'Clear Schedule',
      message: `Are you sure you want to clear all shifts for the week of ${weekLabel(ws)}? This action cannot be undone.`,
      confirmText: 'Clear All',
    });
    if (!confirmed) return;
    try {
      const res = await api.post<ClearWeekResult>('/shifts/clear-week', { weekStart: ws.toISOString() });
      if (!res.deleted.length) {
        toast.info('There are no shifts to clear for the selected week.', 'No Shifts');
      } else {
        undoStack.push({ kind: 'delete', shifts: res.deleted });
        toast.success(`Successfully cleared ${res.deleted.length} shifts from the week`);
      }
      setSelectedIds(new Set());
    } catch (e) {
      toast.error(e);
    } finally {
      invalidate();
    }
  };

  const undoBusy = useRef(false);
  const undo = async () => {
    if (undoBusy.current) return;
    const entry = undoStack.pop();
    if (!entry) {
      toast.info('Nothing to undo');
      return;
    }
    undoBusy.current = true;
    try {
      await revertEntry(entry);
      toast.info('Undone');
    } catch (e) {
      toast.error(e, 'Undo failed');
    } finally {
      undoBusy.current = false;
      invalidate();
    }
  };

  const doPrint = () => {
    try {
      printSchedule({ orgName: orgQ.data?.name ?? 'Schedule', weekStart: ws, shifts: data.shifts, peopleById: data.peopleById });
    } catch (e) {
      toast.error(e);
    }
  };

  const doExport = () => {
    try {
      downloadScheduleCsv(ws, data.shifts, data.peopleById, data.rolesById);
    } catch (e) {
      toast.error(e);
    }
  };

  // ---- Keyboard shortcuts (latest closure via ref; bound once) ----
  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandler.current = (e: KeyboardEvent) => {
    if (e.defaultPrevented || isTypingTarget(e.target)) return;
    if (document.querySelector('.modal-backdrop')) return;
    if (e.key === 'Escape') {
      if (clipboard) {
        setClipboard(null);
        e.preventDefault();
      } else if (selectMode) {
        exitSelectMode();
        e.preventDefault();
      }
      return;
    }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'c') {
      if (selectMode || !focusedShiftId) return;
      if (window.getSelection()?.toString()) return; // let normal text copy work
      const s = data.shifts.find((x) => x.id === focusedShiftId);
      if (!s) return;
      e.preventDefault();
      copyShift(s);
    } else if (k === 'v') {
      const target = hoverRef.current;
      if (!clipboard || !target || selectMode) return;
      e.preventDefault();
      void pasteAt(target);
    } else if (k === 'z' && !e.shiftKey) {
      e.preventDefault();
      void undo();
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyHandler.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ---- Context for the views ----
  const ctx: ScheduleCtx = {
    viewMode: effectiveView,
    weekStart: ws,
    shifts: filteredShifts,
    allShifts: data.shifts,
    people: data.people,
    roles: data.roles,
    rolesById: data.rolesById,
    peopleById: data.peopleById,
    approvedTimeOff: data.approvedTimeOff,
    unavailability: data.unavailability,
    isMobile,
    selectMode,
    selectedIds,
    toggleSelected,
    clipboard,
    copyShift,
    setHoverTarget: (t) => {
      hoverRef.current = t;
    },
    pasteAt,
    focusedShiftId,
    setFocusedShiftId,
    openCreate: (prefill) => setCreateState({ key: Date.now(), prefill }),
    openEdit: (shift) => setEditShift(shift),
    openSelectShift: (list) => setSelectList(list),
    openDayDetail: (date) => setDayDetailDate(date),
    dayDetailDate: effectiveView === 'daily' ? dayDetailDate : null,
    moveShifts,
    createQuick,
    deleteShift,
  };

  const todayMonday = weekStart(new Date());
  const isCurrentWeek = todayMonday.valueOf() === ws.valueOf();

  let view: JSX.Element;
  if (effectiveView === 'grid') view = <GridView />;
  else if (effectiveView === 'weekly') view = <WeeklyView />;
  else view = ctx.dayDetailDate ? <DayDetailView /> : <DailyView />;

  const clipStart = clipboard ? shiftStart(clipboard) : null;

  return (
    <ScheduleContext.Provider value={ctx}>
      <div className={`page sc-page ${isMobile ? 'sc-mobile' : ''}`}>
        {/* Top bar */}
        <div className="sc-topbar no-print">
          {!isMobile && (
            <div className="sc-topbar-left">
              <Segmented<ScheduleViewMode>
                value={viewMode}
                onChange={setViewMode}
                options={[
                  { value: 'daily', label: 'Daily' },
                  { value: 'grid', label: 'Grid' },
                  { value: 'weekly', label: 'Weekly' },
                ]}
              />
            </div>
          )}
          <div className="sc-topbar-center">
            <button className="icon-btn" onClick={() => goToWeek(ws.subtract(7, 'day'))} aria-label="Previous week">
              <ChevronLeft size={20} />
            </button>
            <span className="sc-week-label">{weekLabel(ws)}</span>
            <button className="icon-btn" onClick={() => goToWeek(ws.add(7, 'day'))} aria-label="Next week">
              <ChevronRight size={20} />
            </button>
            <button className="btn btn-outline sc-today" onClick={() => goToWeek(todayMonday)} disabled={isCurrentWeek && !dayDetailDate}>
              Today
            </button>
          </div>
          <div className="sc-topbar-right">
            <button className="btn btn-primary" onClick={() => setAutoOpen(true)}>
              <Cpu size={16} /> Auto Schedule
            </button>
            <Dropdown
              align="right"
              width={200}
              trigger={(open, toggle) => (
                <button className="btn btn-outline" onClick={toggle} aria-expanded={open}>
                  Actions <ChevronDown size={16} />
                </button>
              )}
            >
              {(close) => (
                <>
                  <button
                    className="menu-item danger"
                    onClick={() => {
                      close();
                      void clearWeek();
                    }}
                  >
                    <Trash2 size={16} /> Clear Week
                  </button>
                  <button
                    className="menu-item"
                    onClick={() => {
                      close();
                      doPrint();
                    }}
                  >
                    <Printer size={16} /> Print Schedule
                  </button>
                  <button
                    className="menu-item"
                    onClick={() => {
                      close();
                      doExport();
                    }}
                  >
                    <Download size={16} /> Export CSV
                  </button>
                </>
              )}
            </Dropdown>
          </div>
        </div>

        {/* Toolbar */}
        <div className="sc-toolbar no-print">
          <button className={`btn ${selectMode ? 'btn-grey' : 'btn-outline'}`} onClick={toggleSelectMode}>
            {selectMode ? (
              <>
                <X size={16} /> Cancel
              </>
            ) : (
              <>
                <SquareCheck size={16} /> Select
              </>
            )}
          </button>
          {data.roles.length > 0 && (
            <RoleSelect roles={data.roles} value={activeRoleFilter} onChange={setRoleFilter} noneLabel="All Roles" compact />
          )}
          {selectMode && selectedIds.size > 0 && (
            <button className="btn btn-danger" onClick={bulkDelete}>
              <Trash2 size={16} /> Delete {selectedIds.size} Shift(s)
            </button>
          )}
          {selectMode && selectedIds.size === 0 && <span className="muted small">Click shifts to select them</span>}
        </div>

        {/* View */}
        {data.loading ? (
          <Spinner />
        ) : data.error ? (
          <EmptyState icon={AlertTriangle} title="Could not load the schedule" subtitle={data.error instanceof Error ? data.error.message : String(data.error)} />
        ) : (
          <div className="sc-view">{view}</div>
        )}
      </div>

      {/* Floating cards (bottom-right) */}
      {(clipboard || (autoConflicts && autoConflicts.length > 0)) && (
        <div className="sc-floating no-print">
          {autoConflicts && autoConflicts.length > 0 && (
            <div className="sc-float-card sc-float-warning" role="status">
              <div className="sc-float-head">
                <AlertTriangle size={18} color="#F59E0B" />
                <span className="sc-float-title">Scheduling Conflicts</span>
                <button className="icon-btn" onClick={() => setAutoConflicts(null)} aria-label="Close">
                  <X size={16} />
                </button>
              </div>
              <ul className="sc-float-list">
                {autoConflicts.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </div>
          )}
          {clipboard && clipStart && (
            <div className="sc-float-card sc-float-success" role="status">
              <div className="sc-float-head">
                <Copy size={18} color="#10B981" />
                <span className="sc-float-title">Shift Copied!</span>
                <button className="icon-btn" onClick={() => setClipboard(null)} aria-label="Cancel copy">
                  <X size={16} />
                </button>
              </div>
              <div className="sc-float-text">Hover over a cell and press Ctrl+V to paste, or click a day. Press Esc to cancel.</div>
              <div className="sc-float-meta">
                {shortName(data.peopleById.get(clipboard.personId)?.name ?? '')} · {fmtTime(clipStart)} - {fmtTime(shiftEnd(clipboard))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Modals */}
      {createState && (
        <CreateShiftModal
          key={createState.key}
          prefill={createState.prefill}
          people={data.people}
          roles={data.roles}
          rolesById={data.rolesById}
          ask={ask}
          onClose={() => setCreateState(null)}
          onCreated={(created) => {
            undoStack.push({ kind: 'create', ids: created.map((s) => s.id) });
            invalidate();
          }}
        />
      )}
      {editShift && (
        <EditShiftModal
          key={editShift.id}
          shift={editShift}
          people={data.people}
          roles={data.roles}
          rolesById={data.rolesById}
          ask={ask}
          onClose={() => setEditShift(null)}
          onUpdated={(updated, prev) => {
            undoStack.push({ kind: 'update', changes: [{ id: updated.id, prev }] });
            invalidate();
          }}
          onDelete={confirmAndDelete}
        />
      )}
      {selectList && (
        <SelectShiftModal
          shifts={selectList}
          peopleById={data.peopleById}
          rolesById={data.rolesById}
          onClose={() => setSelectList(null)}
          onPick={(s) => {
            setSelectList(null);
            setEditShift(s);
          }}
        />
      )}
      {autoOpen && (
        <AutoScheduleModal
          initialWeek={ws}
          onClose={() => setAutoOpen(false)}
          onCommitted={(conflicts, week) => {
            setAutoConflicts(conflicts.length ? conflicts : null);
            if (week.valueOf() !== ws.valueOf()) goToWeek(week);
          }}
        />
      )}
      {conflictElement}
    </ScheduleContext.Provider>
  );
}

