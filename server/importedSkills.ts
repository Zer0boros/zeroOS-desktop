import { createHash, randomUUID } from 'node:crypto';
import fs, { constants, type BigIntStats } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ImportedSkillPreview, ImportedSkillView } from '../shared/contracts/importedSkills.js';
import { configFilePath, readConfig } from './config.js';
import { discardOwnedStage } from './lifecycleStoreIO.js';
import { browseZER0Folder } from './storageFolderChooser.js';

const fileName = 'imported-skills.json';
const manifestName = 'SKILL.md';
const manifestLimit = 8 * 1024;
const storeLimit = 128 * 1024;
const skillLimit = 12;
const previewLifetimeMs = 3 * 60_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hash = /^[0-9a-f]{64}$/;
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u;
const nameOk = (name: unknown): name is string => typeof name === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u.test(name) && name === name.trim();
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const at = (file: string) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const sameInode = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
const unchanged = (a: BigIntStats, b: BigIntStats) => sameInode(a, b) && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs && a.size === b.size;
const ownerOnly = (stat: BigIntStats) => stat.uid === BigInt(process.getuid?.() ?? -1) && (stat.mode & 0o022n) === 0n;
const inside = (parent: string, child: string) => parent === child || child.startsWith(parent + path.sep);
function canonicalProtectedRoot(root: string) {
  const resolved = path.resolve(root);
  try {
    return fs.realpathSync.native(resolved);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return resolved;
    throw error;
  }
}

export class ImportedSkillError extends Error {}
const unavailable = (): never => { throw new ImportedSkillError('Imported skills could not be accessed safely.'); };

function directory(folder: string): BigIntStats {
  const info = at(folder);
  if (!info?.isDirectory() || !ownerOnly(info) || fs.realpathSync.native(folder) !== folder) return unavailable();
  return info;
}

// Local inventory/descriptor checks adapted from the earlier first-party Tools/Docs skill reader.
function readBounded(file: string, info: BigIntStats, max: number): string {
  if (!info.isFile() || !ownerOnly(info) || info.nlink !== 1n || info.size < 1n || info.size > BigInt(max)) return unavailable();
  const fd = fs.openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!unchanged(info, fs.fstatSync(fd, { bigint: true }))) return unavailable();
    const bytes = Buffer.alloc(Number(info.size) + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = fs.readSync(fd, bytes, length, bytes.length - length, length);
      if (count === 0) break;
      length += count;
    }
    const named = at(file);
    if (length !== Number(info.size) || !named || !unchanged(info, named) || !unchanged(info, fs.fstatSync(fd, { bigint: true }))) return unavailable();
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, length));
    if (!text.trim() || controls.test(text)) return unavailable();
    return text;
  } finally { fs.closeSync(fd); }
}

function inspectFolder(folder: string, protectedRoots: readonly string[]) {
  if (!path.isAbsolute(folder) || path.normalize(folder) !== folder || folder === '/' || folder === os.homedir() ||
      protectedRoots.some(root => inside(root, folder) || inside(folder, root)))
    throw new ImportedSkillError('Choose a skill folder separate from zeroOS data and settings.');
  try {
    const initial = directory(folder);
    const entries: string[] = [];
    const open = fs.opendirSync(folder);
    try {
      for (let entry = open.readSync(); entry; entry = open.readSync()) {
        if (entries.length >= 32 || entry.name.length > 96 || /[\u0000-\u001f\u007f\p{Cs}]/u.test(entry.name)) return unavailable();
        entries.push(entry.name);
      }
    } finally { open.closeSync(); }
    const file = path.join(folder, manifestName);
    const info = entries.includes(manifestName) ? at(file) : undefined;
    if (!info) return unavailable();
    const text = readBounded(file, info, manifestLimit);
    if (!unchanged(initial, directory(folder))) return unavailable();
    const declared = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1].match(/^name:\s*([^\r\n]+)/m)?.[1]?.trim();
    const heading = /^# ([^\r\n]+)/m.exec(text)?.[1].trim();
    const names = [declared, heading, path.basename(folder)];
    const name = names.find(nameOk);
    if (!name) return unavailable();
    return { name, text, sha256: digest(text), entries: entries.sort() };
  } catch { throw new ImportedSkillError('Choose a folder with a regular UTF-8 SKILL.md file up to 8 KB.'); }
}

type StoredSkill = { id: string; name: string; enabled: boolean; sha256: string; text: string };
type StoredSkills = { version: 1; skills: StoredSkill[] };
type Preview = { value: ImportedSkillPreview; settings: string; identity: BigIntStats; expires: number };
const exact = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

function decode(content: string | null): StoredSkills {
  if (content === null) return { version: 1, skills: [] };
  try {
    const value = JSON.parse(content) as StoredSkills;
    if (!value || !exact(value, ['version', 'skills']) || value.version !== 1 || !Array.isArray(value.skills) || value.skills.length > skillLimit) return unavailable();
    const ids = new Set<string>(), names = new Set<string>();
    for (const skill of value.skills) {
      if (!skill || !exact(skill, ['id', 'name', 'enabled', 'sha256', 'text']) || typeof skill.id !== 'string' || !uuid.test(skill.id) ||
          !nameOk(skill.name) || typeof skill.enabled !== 'boolean' || typeof skill.sha256 !== 'string' || !hash.test(skill.sha256) ||
          typeof skill.text !== 'string' || !skill.text.trim() || controls.test(skill.text) || Buffer.byteLength(skill.text) > manifestLimit ||
          digest(skill.text) !== skill.sha256 || ids.has(skill.id) || names.has(skill.name.toLowerCase())) return unavailable();
      ids.add(skill.id); names.add(skill.name.toLowerCase());
    }
    return value;
  } catch { return unavailable(); }
}

export function createImportedSkills(options: {
  configurationDirectory: () => string;
  protectedRoots: () => Promise<string[]>;
  pickFolder?: typeof browseZER0Folder;
  now?: () => number;
}) {
  const previews = new Map<string, Preview>();
  const now = options.now ?? Date.now;
  let tail = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const result = tail.then(work);
    tail = result.then(() => undefined, () => undefined);
    return result;
  };
  const settings = () => {
    const location = options.configurationDirectory();
    return { location, identity: directory(location) };
  };
  const read = (location: string) => {
    const file = path.join(location, fileName), info = at(file);
    if (!info) return null;
    if ((info.mode & 0o077n) !== 0n) return unavailable();
    return readBounded(file, info, storeLimit);
  };
  const view = (value: StoredSkills): ImportedSkillView => ({ skills: value.skills.map(({ id, name, enabled }) => ({ id, name, enabled })) });
  const bind = (location: string, identity: BigIntStats, check: () => void) => {
    check();
    if (settings().location !== location || !sameInode(directory(location), identity)) return unavailable();
  };
  async function publish(location: string, identity: BigIntStats, previous: string | null, next: string, check: () => void) {
    const target = path.join(location, fileName);
    const staged = target + '.tmp-' + randomUUID();
    bind(location, identity, check);
    const handle = await fs.promises.open(staged, 'wx', 0o600);
    let held: BigIntStats | undefined, published = false;
    try {
      held = fs.fstatSync(handle.fd, { bigint: true });
      await handle.writeFile(next, 'utf8');
      await handle.sync();
      const written = fs.fstatSync(handle.fd, { bigint: true });
      const named = at(staged);
      if (!ownerOnly(written) || written.nlink !== 1n || !named || !unchanged(written, named) || read(location) !== previous)
        return unavailable();
      // Keep the final live Admin check and rename on the same synchronous frontier.
      bind(location, identity, check);
      fs.renameSync(staged, target);
      published = true;
      const directoryFd = fs.openSync(location, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try {
        if (!sameInode(identity, fs.fstatSync(directoryFd, { bigint: true }))) return unavailable();
        fs.fsyncSync(directoryFd);
      } finally { fs.closeSync(directoryFd); }
      if (read(location) !== next) return unavailable();
    } finally {
      try { await handle.close(); } finally {
        if (held && !published) {
          try {
            if (sameInode(directory(location), identity)) discardOwnedStage(staged, held);
          } catch { /* Retain disputed staging for reconciliation. */ }
        }
      }
    }
  }

  function listSkills(check: () => void): ImportedSkillView {
    check();
    const { location, identity } = settings();
    const value = decode(read(location));
    bind(location, identity, check);
    return view(value);
  }
  const expire = () => { for (const [owner, preview] of previews) if (preview.expires <= now()) previews.delete(owner); };

  async function preview(owner: string, check: () => void): Promise<ImportedSkillView> {
    check();
    const selected = settings();
    expire();
    previews.delete(owner);
    if (previews.size >= 8) throw new ImportedSkillError('Too many skill previews are open. Try again in a few minutes.');
    const picked = await (options.pickFolder ?? browseZER0Folder)();
    bind(selected.location, selected.identity, check);
    if (picked.cancelled) return listSkills(check);
    const roots = await options.protectedRoots();
    bind(selected.location, selected.identity, check);
    const available = inspectFolder(picked.path, [selected.location, ...roots.map(canonicalProtectedRoot)]);
    const state = listSkills(check);
    const value = { token: randomUUID(), ...available };
    expire();
    if (previews.size >= 8 && !previews.has(owner)) throw new ImportedSkillError('Too many skill previews are open. Try again in a few minutes.');
    previews.set(owner, { value, settings: selected.location, identity: selected.identity, expires: now() + previewLifetimeMs });
    return { ...state, preview: structuredClone(value) };
  }

  function change(action: Record<string, unknown>, owner: string, check: () => void): Promise<ImportedSkillView> {
    return serial(async () => {
      check();
      const { location, identity } = settings();
      const expected = read(location), current = decode(expected);
      let activated: Preview | undefined;
      switch (action.action) {
        case 'discard-preview': {
          if (!exact(action, ['action', 'token'])) return unavailable();
          const pending = previews.get(owner);
          if (pending?.value.token === action.token) previews.delete(owner);
          return listSkills(check);
        }
        case 'activate': {
          if (!exact(action, ['action', 'token', 'sha256'])) return unavailable();
          expire();
          const review = previews.get(owner);
          if (!review || review.value.token !== action.token || review.value.sha256 !== action.sha256 || review.settings !== location || !sameInode(identity, review.identity))
            throw new ImportedSkillError('Review the skill again before enabling it.');
          if (current.skills.length >= skillLimit) throw new ImportedSkillError('The imported skills limit has been reached.');
          const { name, text, sha256 } = review.value;
          if (current.skills.some(skill => skill.name.toLowerCase() === name.toLowerCase())) throw new ImportedSkillError('A skill with that name is already saved.');
          current.skills.push({ id: randomUUID(), name, text, sha256, enabled: true });
          activated = review;
          break;
        }
        case 'remove':
        case 'set-enabled': {
          const remove = action.action === 'remove';
          if (!exact(action, remove ? ['action', 'id'] : ['action', 'id', 'enabled']) || !remove && typeof action.enabled !== 'boolean') return unavailable();
          const index = current.skills.findIndex(skill => skill.id === action.id);
          if (index < 0) throw new ImportedSkillError('That skill is no longer saved.');
          if (remove) current.skills.splice(index, 1);
          else current.skills[index].enabled = action.enabled as boolean;
          break;
        }
        default: return unavailable();
      }
      const next = JSON.stringify(current);
      if (Buffer.byteLength(next) > storeLimit) throw new ImportedSkillError('The imported skills storage limit has been reached.');
      await publish(location, identity, expected, next, () => {
        check();
        if (activated && (previews.get(owner) !== activated || activated.expires <= now()))
          throw new ImportedSkillError('Review the skill again before enabling it.');
      });
      if (activated && previews.get(owner) === activated) previews.delete(owner);
      return listSkills(check);
    });
  }

  async function select(prompt: string, check: () => void) {
    const matches = prompt.matchAll(/^Use skill:([^\r\n]*)/gm);
    const first = matches.next().value;
    if (!first) return undefined;
    const name = first[1].trim();
    if (!matches.next().done || !nameOk(name))
      throw new ImportedSkillError('Choose one enabled skill by its exact name.');
    check();
    const { location, identity } = settings();
    const selected = decode(read(location)).skills.find(skill => skill.name === name && skill.enabled);
    if (!selected) throw new ImportedSkillError('That imported skill is not enabled on this computer.');
    const verify = () => {
      bind(location, identity, check);
      if (!decode(read(location)).skills.some(skill => skill.id === selected.id && skill.sha256 === selected.sha256 && skill.enabled))
        throw new ImportedSkillError('The imported skill changed while working.');
    };
    verify();
    return { name: selected.name, text: selected.text, verify };
  }
  return { list: listSkills, preview, change, select };
}

const configurationDirectory = () => path.dirname(configFilePath());
export const importedSkills = createImportedSkills({
  configurationDirectory,
  protectedRoots: async () => [(await readConfig()).dataRoot, path.resolve(fileURLToPath(new URL('..', import.meta.url)))],
});
export const selectImportedSkill = importedSkills.select;
