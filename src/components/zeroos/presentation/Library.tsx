import type { ReactNode } from 'react';
import { Search } from 'lucide-react';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Panel } from '../primitives';
import type { LibraryCategory, LibraryPreferences, LibrarySort, LibraryViewMode } from '../../../lib/zeroos/libraryPresentation';

/** Presentation only. Each caller supplies its authorized records and action owners. */
export function LibraryCategories({categories, selected, onChange}: {
  categories: readonly LibraryCategory[];
  selected: LibraryCategory;
  onChange: (category: LibraryCategory) => void;
}) {
  const labels = {all: 'All', images: 'Images', files: 'Files', projects: 'Projects'};
  return <div className="zero-workspace-selector mb-4 flex flex-wrap gap-2" role="group" aria-label="Library categories">
    {categories.map(category => <Button key={category} type="button" size="sm"
      variant={selected === category ? 'default' : 'outline'} aria-pressed={selected === category}
      onClick={() => onChange(category)}>{labels[category]}</Button>)}
  </div>;
}

export function LibraryToolbar({query, onQuery, preferences, types, onChange,
  placeholder = 'Search names, types and provenance', sorts = ['name', 'date', 'size']}: {
  query: string;
  onQuery: (query: string) => void;
  preferences: LibraryPreferences;
  types: readonly (readonly [string, string])[];
  onChange: (patch: Partial<LibraryPreferences>) => void;
  placeholder?: string;
  sorts?: readonly LibrarySort[];
}) {
  const labels = {name: 'Name', date: 'Date', size: 'Size'};
  return <div className="zero-workspace-toolbar mb-4 flex flex-wrap items-center gap-2">
    <div className="relative min-w-[min(100%,220px)] flex-1">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
      <Input aria-label="Search Library metadata" placeholder={placeholder} value={query}
        onChange={event => onQuery(event.target.value)} className="h-9 bg-elevated pl-10" />
    </div>
    <select aria-label="Filter Library type" value={preferences.type}
      onChange={event => onChange({type: event.target.value})}
      className="zero-mobile-select h-9 max-w-full rounded-md border border-border bg-elevated px-2 text-sm text-fg">
      <option value="all">All types</option>
      {types.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>
    <select aria-label="Sort Library" value={preferences.sort}
      onChange={event => onChange({sort: event.target.value as LibrarySort})}
      className="zero-mobile-select h-9 rounded-md border border-border bg-elevated px-2 text-sm text-fg">
      {sorts.map(sort => <option key={sort} value={sort}>{labels[sort]}</option>)}
    </select>
    <Button type="button" size="sm" variant="outline"
      onClick={() => onChange({direction: preferences.direction === 'asc' ? 'desc' : 'asc'})}>
      {preferences.direction === 'asc' ? 'Ascending' : 'Descending'}
    </Button>
    {(['grid', 'list'] as const).map(view => <Button key={view} type="button" size="sm"
      variant={preferences.view === view ? 'secondary' : 'outline'} aria-pressed={preferences.view === view}
      onClick={() => onChange({view})}>{view === 'grid' ? 'Grid' : 'List'}</Button>)}
  </div>;
}

export function LibraryRecords({view, children}: {view: LibraryViewMode; children: ReactNode}) {
  return <div className={view === 'grid'
    ? 'zero-workspace-grid grid gap-3 sm:grid-cols-2 xl:grid-cols-3'
    : 'zero-workspace-list grid gap-2'}>{children}</div>;
}

export function LibraryRecordFrame({children}: {children: ReactNode}) {
  return <Panel presentation="control-group" className="zero-workspace-record min-w-0">{children}</Panel>;
}

export function LibraryRecordHeader({icon, name, metadata, children}: {
  icon: ReactNode; name: string; metadata: string; children?: ReactNode;
}) {
  return <div className="flex items-start gap-3">
    {icon}
    <div className="min-w-0 flex-1">
      <p className="truncate font-medium" title={name}>{name}</p>
      <p className="mt-1 break-words text-xs text-subtle">{metadata}</p>
      {children}
    </div>
  </div>;
}
