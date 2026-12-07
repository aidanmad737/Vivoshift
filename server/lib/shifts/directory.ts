// People / role lookups shared by the people, roles and shifts routes.
import { eq, inArray } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.js';
import { people, personRoles, roles } from '../../db/schema.js';
import type { Person } from '../../../shared/types.js';
import { notFound } from '../http.js';
import { toPerson, type RoleRow } from '../serialize.js';

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

/** Every person with their role ids, sorted by name (case-insensitive). */
export async function loadPeople(db: DbOrTx): Promise<Person[]> {
  const rows = await db.select().from(people);
  const links = await db.select().from(personRoles);
  const map = new Map<string, number[]>();
  for (const l of links) {
    const list = map.get(l.personId) ?? [];
    list.push(l.roleId);
    map.set(l.personId, list);
  }
  return rows.map((r) => toPerson(r, map.get(r.id) ?? [])).sort(byName);
}

/** One person with role ids, or null. */
export async function findPerson(db: DbOrTx, id: string): Promise<Person | null> {
  const rows = await db.select().from(people).where(eq(people.id, id)).limit(1);
  if (!rows[0]) return null;
  const links = await db.select().from(personRoles).where(eq(personRoles.personId, id));
  return toPerson(
    rows[0],
    links.map((l) => l.roleId),
  );
}

/** One person with role ids; 404 when missing. */
export async function loadPerson(db: DbOrTx, id: string): Promise<Person> {
  const p = await findPerson(db, id);
  if (!p) throw notFound('Person not found.');
  return p;
}

/** Map id -> name for the given person ids (missing ids are absent). */
export async function namesById(db: DbOrTx, ids: string[]): Promise<Map<string, string>> {
  const uniq = [...new Set(ids)];
  if (uniq.length === 0) return new Map();
  const rows = await db.select({ id: people.id, name: people.name }).from(people).where(inArray(people.id, uniq));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** Map id -> role row for the given role ids (missing ids are absent). */
export async function rolesById(db: DbOrTx, ids: number[]): Promise<Map<number, RoleRow>> {
  const uniq = [...new Set(ids)];
  if (uniq.length === 0) return new Map();
  const rows = await db.select().from(roles).where(inArray(roles.id, uniq));
  return new Map(rows.map((r) => [r.id, r]));
}

export { byName };
