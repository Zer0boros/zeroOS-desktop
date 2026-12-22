/** RB3 L4 (Helper2): ordinary host-wide settings, stored on the server so a Super can edit them.
 *  Allowlist only. Data location, purge, backup, restore, recovery, network, private connection,
 *  security and disconnect-all are refused here by name: they stay Mac admin only on their own routes. */
import fs from 'node:fs/promises';
import {renameSync} from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import type {OrdinarySettings, OrdinarySettingsView} from '../shared/contracts/helper2Rb3.js';

export const ORDINARY_DEFAULTS: Readonly<OrdinarySettings> = Object.freeze({ displayName: 'zeroOS', workspaceName: 'Home', autosave: true });
export const MAC_ADMIN_ONLY_SETTINGS = Object.freeze(['dataRoot', 'dataLocation', 'purge', 'backup', 'restore', 'recovery', 'network', 'privateConnection', 'security', 'disconnectAll', 'launchOnStartup'] as const);
const KEYS = Object.keys(ORDINARY_DEFAULTS) as (keyof OrdinarySettings)[];

export class SettingsRefusal extends Error {
  constructor(readonly status: 400 | 403 | 409 | 503, readonly code: string, message: string) { super(message); }
}
/** Review L-5: a damaged or unreadable settings file is a server fault (5xx), never the caller's "Invalid JSON". */
const unreadable = () => new SettingsRefusal(503, 'ZEROOS-SETTINGS-UNREADABLE', 'Settings could not be read on this computer.');
const TMP = /^ordinary\.json\.[0-9a-f]{12}\.tmp$/;
const bad = (m: string) => new SettingsRefusal(400, 'ZEROOS-SETTINGS-400', m);

function validText(v: unknown) { return typeof v === 'string' && v.trim().length >= 1 && v.trim().length <= 80 && !/[\u0000-\u001f\u007f]/.test(v); }
export function parseChange(body: unknown): { expectedRevision: number; changes: Partial<OrdinarySettings> } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('A settings change is required.');
  const b = body as Record<string, unknown>;
  if (Object.keys(b).sort().join() !== 'changes,expectedRevision') throw bad('Only expectedRevision and changes are accepted.');
  if (!Number.isSafeInteger(b.expectedRevision) || (b.expectedRevision as number) < 0) throw bad('expectedRevision must be a whole number.');
  const c = b.changes;
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw bad('changes must be an object.');
  const keys = Object.keys(c);
  const denied = keys.filter(k => (MAC_ADMIN_ONLY_SETTINGS as readonly string[]).includes(k));
  if (denied.length) throw new SettingsRefusal(403, 'ZEROOS-SETTINGS-403', `Only the Admin can change ${denied.join(', ')} on this computer.`);
  if (!keys.length) throw bad('No change.');
  const out: Partial<OrdinarySettings> = {};
  for (const k of keys) {
    const v = (c as Record<string, unknown>)[k];
    if (k === 'displayName' || k === 'workspaceName') { if (!validText(v)) throw bad(`${k} must be 1 to 80 characters.`); out[k] = (v as string).trim(); }
    else if (k === 'autosave') { if (typeof v !== 'boolean') throw bad(`${k} must be true or false.`); out[k] = v; }
    else throw bad(`Unknown setting ${k.slice(0, 40)}.`);
  }
  return { expectedRevision: b.expectedRevision as number, changes: out };
}

type Stored = { version: 1; revision: number; settings: OrdinarySettings };
export function createOrdinarySettings(root: () => Promise<string>) {
  const file = async () => path.join(await root(), 'settings', 'ordinary.json');
  /** Review L-5: leftovers of an interrupted write (only this module's own ordinary.json.<12 hex>.tmp names) are
   *  removed once, inside the write queue, so an in-flight write's temp file is never touched. */
  let swept = false;
  async function sweep() {
    if (swept) return;
    const dir = path.dirname(await file());
    let names: string[] = [];
    try { names = await fs.readdir(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw unreadable(); }
    for (const n of names) if (TMP.test(n)) await fs.rm(path.join(dir, n), { force: true });
    swept = true;
  }
  async function load(): Promise<Stored> {
    await sweep();
    let text: string;
    try { text = await fs.readFile(await file(), 'utf8'); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, revision: 0, settings: { ...ORDINARY_DEFAULTS } }; throw unreadable(); }
    let raw: Stored;
    try { raw = JSON.parse(text) as Stored; } catch { throw unreadable(); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw unreadable();
    const settings = { ...ORDINARY_DEFAULTS };
    for (const k of KEYS) if (typeof raw.settings?.[k] === typeof ORDINARY_DEFAULTS[k]) (settings as Record<string, unknown>)[k] = raw.settings[k];
    return { version: 1, revision: Number.isSafeInteger(raw.revision) ? raw.revision : 0, settings };
  }
  const view = (s: Stored): OrdinarySettingsView => ({ version: 1, revision: s.revision, settings: { ...s.settings }, editableBy: ['mac-admin', 'super'], macAdminOnly: MAC_ADMIN_ONLY_SETTINGS });
  let queue: Promise<unknown> = Promise.resolve();
  return {
    read(): Promise<OrdinarySettingsView> {
      const run = queue.then(async () => view(await load()));
      queue = run.catch(() => undefined);
      return run;
    },
    update(body: unknown, checkAuthority?: () => void): Promise<OrdinarySettingsView> {
      const run = queue.then(async () => {
        checkAuthority?.();
        const { expectedRevision, changes } = parseChange(body);
        const cur = await load();
        if (cur.revision !== expectedRevision) throw new SettingsRefusal(409, 'ZEROOS-SETTINGS-409', 'Settings changed elsewhere. Refresh and try again.');
        const next: Stored = { version: 1, revision: cur.revision + 1, settings: { ...cur.settings, ...changes } };
        const f = await file(), tmp = `${f}.${randomBytes(6).toString('hex')}.tmp`;
        await fs.mkdir(path.dirname(f), { recursive: true });
        try {
          await fs.writeFile(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
          // Role revocation and disconnect callbacks cannot interleave this check and publication.
          checkAuthority?.();
          renameSync(tmp, f);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') await fs.rm(tmp, {force:true});
          throw error;
        }
        return view(next);
      });
      queue = run.catch(() => undefined);
      return run;
    },
  };
}
export const ordinarySettings = createOrdinarySettings(async () => (await import('./config.js')).readConfig().then(c => c.dataRoot));
