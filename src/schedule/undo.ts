// In-memory Undo stack for schedule operations (create, update, move, delete, bulk delete, clear week).
// Lives at module level so it survives navigating away from the Schedule screen and back.
import { api } from '../api/client';
import type {
  BulkDeleteShiftsResult,
  CreateShiftsInput,
  CreateShiftsResult,
  Id,
  Shift,
  ShiftInput,
  UpdateShiftInput,
} from '../../shared/types';

/**
 * The fields of a shift that an update/move changed, holding their PREVIOUS values.
 * `tasksDone` is the checklist before a role change (the server resets it, rule 5); Undo sends it
 * back only when it restores `roleId`.
 */
export type UndoFields = Pick<UpdateShiftInput, 'personId' | 'startTime' | 'durationHours' | 'description' | 'roleId' | 'tasksDone'>;

export type UndoEntry =
  | { kind: 'create'; ids: Id[] }
  | { kind: 'update'; changes: { id: Id; prev: UndoFields }[] }
  | { kind: 'delete'; shifts: Shift[] };

const MAX_UNDO = 20;
let stack: UndoEntry[] = [];

export const undoStack = {
  push(entry: UndoEntry) {
    if (entry.kind === 'create' && !entry.ids.length) return;
    if (entry.kind === 'update' && !entry.changes.length) return;
    if (entry.kind === 'delete' && !entry.shifts.length) return;
    stack.push(entry);
    if (stack.length > MAX_UNDO) stack = stack.slice(-MAX_UNDO);
  },
  pop(): UndoEntry | undefined {
    return stack.pop();
  },
  size(): number {
    return stack.length;
  },
  clear() {
    stack = [];
  },
  /** Re-point remaining entries after a restored shift came back under a different id. */
  remap(map: Map<Id, Id>) {
    if (!map.size) return;
    const m = (id: Id) => map.get(id) ?? id;
    stack = stack.map((e): UndoEntry => {
      if (e.kind === 'create') return { kind: 'create', ids: e.ids.map(m) };
      if (e.kind === 'update') return { kind: 'update', changes: e.changes.map((c) => ({ ...c, id: m(c.id) })) };
      return { kind: 'delete', shifts: e.shifts.map((s) => ({ ...s, id: m(s.id) })) };
    });
  },
};

/** Restore-input for a deleted shift: same id, tasks, person, time, role and description. */
export function restoreInput(s: Shift): ShiftInput {
  return {
    id: s.id,
    tasksDone: s.tasksDone,
    personId: s.personId,
    startTime: s.startTime,
    durationHours: s.durationHours,
    description: s.description,
    roleId: s.roleId,
  };
}

/** Recreate deleted shifts silently with their original ids. Returns the id remap (old -> new) for any that changed. */
export async function restoreShifts(shifts: Shift[]): Promise<{ created: Shift[]; errors: string[]; remap: Map<Id, Id> }> {
  const body: CreateShiftsInput = { shifts: shifts.map(restoreInput), overrideConflicts: true, silent: true };
  const res = await api.post<CreateShiftsResult>('/shifts', body);
  const remap = new Map<Id, Id>();
  const createdIds = new Set(res.created.map((s) => s.id));
  const failedIdx = new Set(res.errors.map((e) => e.index));
  const unmatched = res.created.filter((c) => !shifts.some((s) => s.id === c.id));
  shifts.forEach((s, i) => {
    if (createdIds.has(s.id) || failedIdx.has(i)) return;
    const hit = unmatched.find(
      (c) => c.personId === s.personId && new Date(c.startTime).getTime() === new Date(s.startTime).getTime(),
    );
    if (hit) remap.set(s.id, hit.id);
  });
  return { created: res.created, errors: res.errors.map((e) => (e.message.includes(e.personName) ? e.message : `${e.personName}: ${e.message}`)), remap };
}

/** Reverse one entry via the API. Throws (with a readable message) when it cannot be fully reversed. */
export async function revertEntry(entry: UndoEntry): Promise<void> {
  if (entry.kind === 'create') {
    await api.post<BulkDeleteShiftsResult>('/shifts/bulk-delete', { ids: entry.ids, silent: true });
    return;
  }
  if (entry.kind === 'update') {
    for (const c of [...entry.changes].reverse()) {
      const { tasksDone, ...fields } = c.prev;
      const body: UpdateShiftInput = { ...fields, overrideConflicts: true, silent: true };
      if (fields.roleId !== undefined && tasksDone) body.tasksDone = tasksDone;
      await api.patch<Shift>(`/shifts/${c.id}`, body);
    }
    return;
  }
  const { errors, remap } = await restoreShifts(entry.shifts);
  undoStack.remap(remap);
  if (errors.length) throw new Error(`Some shifts could not be restored:\n${errors.join('\n')}`);
}
