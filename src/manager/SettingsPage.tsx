import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Download, RotateCcw, Upload } from 'lucide-react';
import type { ExportData, OkResult, Organization, Person, UpdateOrganizationInput } from '../../shared/types';
import { useCurrentPerson, sortForViewAs } from '../lib/currentPerson';
import { api } from '../api/client';
import { qk, useOrg } from '../api/queries';
import { dateKey } from '../lib/time';
import { useConfirm } from '../components/ui/Confirm';
import { useToast } from '../components/ui/Toast';
import './manager.css';

const ARRAY_KEYS: (keyof ExportData)[] = [
  'people',
  'roles',
  'shifts',
  'timeOff',
  'unavailability',
  'swaps',
  'conversations',
  'conversationMembers',
  'messages',
  'notifications',
];

/** Light structural check so an obviously wrong file is rejected before replacing everything. */
function validateExport(x: unknown): x is ExportData {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  if (o.version !== 1) return false;
  if (!o.organization || typeof o.organization !== 'object') return false;
  if (!o.preset || typeof o.preset !== 'object' || !Array.isArray((o.preset as Record<string, unknown>).shifts)) return false;
  return ARRAY_KEYS.every((k) => Array.isArray(o[k]));
}

export function SettingsPage() {
  const qc = useQueryClient();
  const { me, setPersonId } = useCurrentPerson();
  /**
   * Reset/import replace every person id: keep the current person if they still exist (same id, or the same
   * name and access after a reset re-created them), else switch to the first manager.
   */
  const reselectPerson = async () => {
    const fresh = await api.get<Person[]>('/people');
    // Prime the cache first and let the "View as" provider re-render with it (query observers are notified
    // asynchronously): with the stale list it cannot find the new id and would fall back to the first manager.
    qc.setQueryData(qk.people, fresh);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const list = sortForViewAs(fresh);
    const keep =
      list.find((p) => p.id === me?.id) ?? list.find((p) => p.name === me?.name && p.isManager === me?.isManager);
    const next = keep ?? list.find((p) => p.isManager) ?? list[0];
    if (next) setPersonId(next.id); // also invalidates every query under the new identity
    else await qc.invalidateQueries();
  };
  const toast = useToast();
  const confirm = useConfirm();
  const orgQ = useOrg();
  const [name, setName] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [busy, setBusy] = useState<'export' | 'import' | 'reset' | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (orgQ.data) setName(orgQ.data.name);
  }, [orgQ.data?.name]);

  const saveName = async () => {
    const n = name.trim();
    if (!n) {
      toast.error('Organization name is required');
      return;
    }
    setSavingName(true);
    try {
      const body: UpdateOrganizationInput = { name: n };
      const org = await api.patch<Organization>('/org', body);
      qc.setQueryData(qk.org, org);
      toast.success('Organization name updated');
    } catch (e) {
      toast.error(e);
    } finally {
      setSavingName(false);
    }
  };

  const exportData = async () => {
    setBusy('export');
    try {
      const data = await api.get<ExportData>('/org/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `vivoshift-export-${dateKey(new Date())}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success('Data exported');
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-selecting the same file
    if (!file) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      toast.error('That file is not valid JSON.');
      return;
    }
    if (!validateExport(parsed)) {
      toast.error('That file is not a Vivoshift export (version 1).');
      return;
    }
    const data = parsed;
    const { confirmed } = await confirm({
      title: 'Import Data',
      message: `Replace ALL current data with "${file.name}" (${data.people.length} people, ${data.shifts.length} shifts)? This action cannot be undone.`,
      confirmText: 'Import',
    });
    if (!confirmed) return;
    setBusy('import');
    try {
      await api.post<OkResult>('/org/import', data);
      await reselectPerson();
      toast.success('Data imported successfully');
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(null);
    }
  };

  const reset = async () => {
    const { confirmed } = await confirm({
      title: 'Reset Demo Data',
      message: 'This will erase all current data and reload the demo data. This action cannot be undone.',
      confirmText: 'Reset',
    });
    if (!confirmed) return;
    setBusy('reset');
    try {
      await api.post<OkResult>('/org/reset');
      await reselectPerson();
      toast.success('Demo data has been reset');
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };

  const dirty = !!orgQ.data && name.trim() !== orgQ.data.name;

  return (
    <div className="page">
      <div className="page-header">
        <div className="page-title">Settings</div>
      </div>
      <div className="mg-settings">
        <section className="card mg-settings-card">
          <h2>Organization</h2>
          <p>The name shown on printed schedules and across the app.</p>
          <label className="label" htmlFor="mg-org-name">
            Organization name
          </label>
          <div className="mg-settings-row">
            <input
              id="mg-org-name"
              className="input"
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && dirty) void saveName();
              }}
              disabled={orgQ.isLoading}
            />
            <button className="btn btn-primary btn-lg" onClick={saveName} disabled={!dirty || savingName}>
              {savingName ? 'Saving...' : 'Save'}
            </button>
          </div>
        </section>

        <section className="card mg-settings-card">
          <h2>Backup &amp; Restore</h2>
          <p>Download everything as a JSON file, or restore from a previous export. Importing replaces all current data.</p>
          <div className="mg-settings-row">
            <button className="btn btn-secondary btn-lg" onClick={exportData} disabled={busy !== null}>
              <Download size={18} /> {busy === 'export' ? 'Exporting...' : 'Export all data (JSON)'}
            </button>
            <button className="btn btn-outline btn-lg" onClick={() => fileRef.current?.click()} disabled={busy !== null}>
              <Upload size={18} /> {busy === 'import' ? 'Importing...' : 'Import data (JSON)'}
            </button>
            <input ref={fileRef} type="file" accept="application/json,.json" style={{ display: 'none' }} onChange={onFile} />
          </div>
        </section>

        <section className="card mg-settings-card">
          <h2>Demo Data</h2>
          <p>Erase everything and reload the demo restaurant: people, roles, the preset template and two weeks of shifts.</p>
          <button className="btn btn-danger btn-lg" onClick={reset} disabled={busy !== null}>
            <RotateCcw size={18} /> {busy === 'reset' ? 'Resetting...' : 'Reset demo data'}
          </button>
        </section>
      </div>
    </div>
  );
}
