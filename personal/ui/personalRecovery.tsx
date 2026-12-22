import React, { useState } from 'react';
import { Button } from '../../src/components/ui/button';
import { recoveryRemaining, visibleRecoveryItems, type RecoverySort } from '../../src/lib/zeroos/recoveryPresentation';

export type PersonalRecoveryRow = {
  id: string;
  title: string;
  state?: 'active' | 'archived' | 'deleted';
  deletedAt?: number;
  purgeAfter?: number;
};

export function PersonalLifecycleLabel({ row }: { row: PersonalRecoveryRow }) {
  const remaining = recoveryRemaining(row.purgeAfter);
  return <p className={'text-xs ' + (row.state !== 'deleted' || remaining.tone === 'muted' ? 'text-muted' : remaining.tone === 'warn' ? 'text-warn' : 'text-fail')}>
    {row.state === 'deleted' ? `Recently Deleted · ${remaining.text}` : row.state === 'archived' ? 'Archived' : 'Active'}
  </p>;
}

const sorts: { value: RecoverySort; label: string }[] = [
  { value: 'soonest', label: 'Soonest deletion' },
  { value: 'latest', label: 'Latest deletion' },
  { value: 'name-asc', label: 'Name A → Z' },
  { value: 'name-desc', label: 'Name Z → A' },
  { value: 'recently-deleted', label: 'Recently deleted' },
  { value: 'oldest-deleted', label: 'Oldest deleted' },
];
const date = (value: number | undefined) => typeof value === 'number' && Number.isFinite(value) && Number.isFinite(new Date(value).getTime())
  ? new Date(value).toLocaleString() : 'Date unavailable';

/** Projection of the currently admitted Personal rows; mutations stay with their existing owners. */
export function PersonalRecentlyDeleted<T extends PersonalRecoveryRow>({ rows, canRestore, onRestore, onOpen, onRefresh, refreshDisabled }: {
  rows: T[];
  canRestore: (row: T) => boolean;
  onRestore: (row: T) => void;
  onOpen: (row: T) => void;
  onRefresh: () => void;
  refreshDisabled: boolean;
}) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<RecoverySort>('soonest');
  const byId = new Map(rows.map(row => [row.id, row]));
  const visible = visibleRecoveryItems(rows.filter(row => row.state === 'deleted').map(row => ({
    key: row.id, kind: 'chat', id: row.id, title: row.title, deletedAt: row.deletedAt, purgeAfter: row.purgeAfter,
  })), 'chat', query, sort);
  return <div className="space-y-4">
    <div><h3 className="text-lg font-semibold">Recently Deleted</h3>
      <p className="text-sm text-muted">Recover your chats before their recovery deadlines.</p></div>
    <div className="flex flex-col gap-2 sm:flex-row">
      <input className="zero-field min-w-0 flex-1 rounded-md border border-border bg-panel p-3" aria-label="Search Recently Deleted"
        placeholder="Search names and titles" value={query} onChange={event => setQuery(event.target.value)}/>
      <select className="zero-mobile-select h-11 rounded-md border border-border bg-panel px-2 text-sm" aria-label="Sort Recently Deleted"
        value={sort} onChange={event => setSort(event.target.value as RecoverySort)}>
        {sorts.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
      <Button variant="outline" disabled={refreshDisabled} onClick={onRefresh}>Refresh</Button>
    </div>
    {!visible.length && <p className="py-5 text-sm text-muted">No matching recoverable chats.</p>}
    <div className="space-y-3">{visible.map(item => {
      const row = byId.get(item.id)!;
      return <div key={item.key} className="min-w-0 rounded-lg bg-elevated p-4 shadow-[var(--shadow-border)]">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <button className="break-words text-left font-medium" onClick={() => onOpen(row)}>{row.title}</button>
            <p className="text-xs text-muted">Chat</p>
            <p className="text-xs text-muted">Deleted: {date(row.deletedAt)}</p>
            <PersonalLifecycleLabel row={row}/>
          </div>
          <Button size="sm" disabled={!canRestore(row)} onClick={() => onRestore(row)}>Restore chat</Button>
        </div>
      </div>;
    })}</div>
  </div>;
}
