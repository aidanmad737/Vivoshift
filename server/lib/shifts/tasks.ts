// Rule 5 helpers: tasks_done is a boolean[] parallel to the role's task list.

/** Fresh checklist for a role: all false, or [] with no role. */
export function resetTasks(roleTasks: string[] | null | undefined): boolean[] {
  return (roleTasks ?? []).map(() => false);
}

/** Pads/truncates a done list to the role's task count (used by Undo restores). */
export function fitTasks(done: unknown, roleTasks: string[] | null | undefined): boolean[] {
  const src = Array.isArray(done) ? done : [];
  return (roleTasks ?? []).map((_, i) => src[i] === true);
}

/**
 * After a role's task list changes: tasks whose name still exists keep their done flag,
 * new tasks start false.
 */
export function remapTasks(oldTasks: string[], newTasks: string[], done: boolean[]): boolean[] {
  const byName = new Map<string, boolean>();
  oldTasks.forEach((t, i) => {
    if (!byName.has(t)) byName.set(t, done[i] === true);
  });
  return newTasks.map((t) => byName.get(t) ?? false);
}

/** Trim, drop empties, dedupe (first occurrence wins). */
export function normalizeTasks(input: unknown): string[] | null {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (typeof raw !== 'string') return null;
    const t = raw.trim();
    const key = t.toLowerCase(); // duplicates are ignored case-insensitively; the first spelling wins
    if (!t || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

export const sameList = <T>(a: T[], b: T[]) => a.length === b.length && a.every((x, i) => x === b[i]);
