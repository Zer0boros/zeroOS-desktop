import type { PresentedAsset } from './assetsApi';
import type { KnowledgeSource } from './knowledgeApi';
import type { AccessLevel, Project } from './types';

export type LibraryCategory = 'all' | 'images' | 'files' | 'projects';
export type LibraryViewMode = 'grid' | 'list';
export type LibrarySort = 'name' | 'date' | 'size';
export type LibraryDirection = 'asc' | 'desc';
export type LibraryPreferences = {
  category: LibraryCategory;
  view: LibraryViewMode;
  sort: LibrarySort;
  direction: LibraryDirection;
  type: string;
};
export type LibraryRecord = {
  key: string;
  kind: 'image' | 'file' | 'project';
  name: string;
  type: string;
  typeLabel: string;
  date?: number;
  dateLabel: 'Created' | 'Imported' | 'Updated';
  size?: number;
  searchText: string;
  asset?: PresentedAsset;
  source?: KnowledgeSource;
  project?: Project;
};

const PREFS_KEY = 'zeroos-library-browse-v1';
const DEFAULT_PREFS: LibraryPreferences = { category: 'all', view: 'grid', sort: 'name', direction: 'asc', type: 'all' };
const FILE_TYPES = new Set(['.pdf', '.docx', '.txt', '.md', '.markdown', '.csv', '.json', '.html', '.htm']);
const IMAGE_TYPES = new Set(['.png', '.jpg', '.jpeg', '.webp']);

function extension(value: string): string {
  const match = /\.[a-z0-9]+$/i.exec(value);
  return match?.[0].toLowerCase() ?? '';
}
function validDate(value: number | string): number | undefined {
  const number = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(number) && Number.isFinite(new Date(number).getTime()) && number >= 0 ? number : undefined;
}
function validSize(value: number): number | undefined {
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function libraryRecords(sources: KnowledgeSource[], assets: PresentedAsset[], projects: Project[]): LibraryRecord[] {
  return [
    ...sources.map((source): LibraryRecord => {
      const suffix = source.extension.toLowerCase();
      return { key: `file:${source.id}`, kind: 'file', name: source.relativePath || source.name,
        type: `file:${suffix}`, typeLabel: suffix || 'File', date: validDate(source.importedAt), dateLabel: 'Imported',
        size: validSize(source.sizeBytes), source,
        searchText: [source.name, source.relativePath, suffix, source.sourceType, source.state, source.availability].join(' ').toLowerCase() };
    }),
    ...assets.map((asset): LibraryRecord => {
      const suffix = extension(asset.filename);
      return { key: `image:${asset.id}`, kind: 'image', name: asset.filename,
        type: `image:${suffix}`, typeLabel: suffix || 'Image', date: validDate(asset.createdAt), dateLabel: 'Created', asset,
        searchText: [asset.filename, suffix, asset.prompt, asset.source, ...asset.presentation.references.flatMap(reference =>
          [reference.conversationTitle, reference.projectName, reference.state])].join(' ').toLowerCase() };
    }),
    ...projects.map((project): LibraryRecord => ({ key: `project:${project.id}`, kind: 'project', name: project.name,
      type: 'project', typeLabel: 'Project', date: validDate(project.updatedAt), dateLabel: 'Updated', project,
      searchText: [project.name, project.note, project.state ?? 'active'].join(' ').toLowerCase() })),
  ];
}

export function selectLibraryRecords(records: LibraryRecord[], selection: Pick<LibraryPreferences, 'category' | 'type' | 'sort' | 'direction'> & { query: string }): LibraryRecord[] {
  const query = selection.query.trim().toLowerCase();
  const kind = selection.category === 'images' ? 'image' : selection.category === 'files' ? 'file' : selection.category === 'projects' ? 'project' : null;
  return records.filter(record => (!kind || record.kind === kind) && (selection.type === 'all' || record.type === selection.type)
    && (!query || record.searchText.includes(query))).sort((left, right) => {
    if (selection.sort !== 'name') {
      const a = selection.sort === 'date' ? left.date : left.size;
      const b = selection.sort === 'date' ? right.date : right.size;
      if (a === undefined || b === undefined) {
        if (a === undefined && b !== undefined) return 1;
        if (b === undefined && a !== undefined) return -1;
      } else if (a !== b) return selection.direction === 'asc' ? a - b : b - a;
    }
    const names = left.name.localeCompare(right.name, undefined, { sensitivity: 'base' });
    if (names !== 0) return selection.sort === 'name' && selection.direction === 'desc' ? -names : names;
    return left.key.localeCompare(right.key);
  });
}

/** Fix B4 (the Owner t1081u): with the user chat set open on this Mac seat, the Library lists only
 *  generated images that belong to that set: unreferenced images, or images whose every chat
 *  reference is in the user set. An image also used by an admin or advanced chat stays out of the
 *  user view, so no other set's chat title appears in its card, search text, details or delete
 *  confirmation. Presentation only; the server still decides what /assets returns. */
export function userSetAssets(assets: PresentedAsset[]): PresentedAsset[] {
  return assets.filter(asset => asset.presentation.references.every(reference => reference.access === 'user'));
}
/** Pending file cleanups carry no chat set, so in the user set view only those for an image of that
 *  set are listed (fail closed); every other pending cleanup stays in the admin set view. */
export function userSetPendingCleanups<T extends { id: string }>(pending: T[], userAssets: PresentedAsset[]): T[] {
  const ids = new Set(userAssets.map(asset => asset.id));
  return pending.filter(item => ids.has(item.id));
}

export function normalizeLibraryPreferences(value: unknown, access: AccessLevel): LibraryPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...DEFAULT_PREFS };
  const input = value as Record<string, unknown>;
  const category: LibraryCategory = input.category === 'images' || input.category === 'files' || input.category === 'projects' ? input.category : 'all';
  const type = typeof input.type === 'string' && (input.type === 'project' || input.type === 'all'
    || (input.type.startsWith('file:') && FILE_TYPES.has(input.type.slice(5)))
    || (input.type.startsWith('image:') && IMAGE_TYPES.has(input.type.slice(6)))) ? input.type : 'all';
  return {
    category: access === 'user' && category === 'images' ? 'all' : category,
    view: input.view === 'list' ? 'list' : 'grid',
    sort: input.sort === 'date' || input.sort === 'size' ? input.sort : 'name',
    direction: input.direction === 'desc' ? 'desc' : 'asc',
    type: access === 'user' && type.startsWith('image:') ? 'all' : type,
  };
}

type SessionRead = { getItem(key: string): string | null };
type SessionWrite = { setItem(key: string, value: string): void };
export function readLibraryPreferences(access: AccessLevel, storage?: SessionRead): LibraryPreferences {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.sessionStorage : undefined);
    const raw = store?.getItem(PREFS_KEY);
    return normalizeLibraryPreferences(raw ? JSON.parse(raw) as unknown : null, access);
  } catch { return { ...DEFAULT_PREFS }; }
}
export function writeLibraryPreferences(value: LibraryPreferences, storage?: SessionWrite): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.sessionStorage : undefined);
    store?.setItem(PREFS_KEY, JSON.stringify(value));
  } catch { /* Browser storage is optional for view preferences. */ }
}
