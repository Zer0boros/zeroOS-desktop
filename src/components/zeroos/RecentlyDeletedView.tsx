"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { conversationDurability, loadConversationView } from '@/lib/zeroos/conversationApi';
import { recoveryTimingBlock, ADMIN_TIME_REQUIRED } from '@/lib/zeroos/recoveryClock';
import { RESTORE_CLOCK_REFUSAL, RESTORE_EXPIRED_REFUSAL, restoreRefusalGuidance } from '@/lib/zeroos/restoreGuidance';
import { recoveryItems, recoveryRemaining, recoveryScopes, visibleRecoveryItems,
  type RecoveryFilter, type RecoverySort } from '@/lib/zeroos/recoveryPresentation';
import { useZeroOS } from '@/lib/zeroos/store';
import { presentationAccess } from '@/lib/zeroos/nav';
import type { AccessLevel, Conversation } from '@/lib/zeroos/types';

const SORTS: { value: RecoverySort; label: string }[] = [
  { value: 'soonest', label: 'Soonest deletion' },
  { value: 'latest', label: 'Latest deletion' },
  { value: 'name-asc', label: 'Name A → Z' },
  { value: 'name-desc', label: 'Name Z → A' },
  { value: 'recently-deleted', label: 'Recently deleted' },
  { value: 'oldest-deleted', label: 'Oldest deleted' },
];

function deletedDate(value: number | undefined) {
  return typeof value === 'number' && Number.isFinite(value) && Number.isFinite(new Date(value).getTime())
    ? new Date(value).toLocaleString() : 'Date unavailable';
}

export function RecentlyDeletedView() {
  // Administration presentation (all three partitions) opens on the local Mac seat.
  const access = useZeroOS(state => presentationAccess(state.access, state.localSeat));
  const projects = useZeroOS(state => state.projects);
  const conversations = useZeroOS(state => state.conversations);
  const hydrateConversations = useZeroOS(state => state.hydrateConversations);
  const transitionConversation = useZeroOS(state => state.transitionConversation);
  const restoreProject = useZeroOS(state => state.restoreProject);
  const [loaded, setLoaded] = useState<{ access: AccessLevel; chats: Partial<Record<AccessLevel, Conversation[]>> }>();
  const [filter, setFilter] = useState<RecoveryFilter>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<RecoverySort>('soonest');
  const [busy, setBusy] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const version = useRef(0);
  const actionBusy = useRef(false);

  const refresh = useCallback(async () => {
    const current = ++version.current;
    setLoading(true);
    try {
      const scopes = recoveryScopes(access);
      const lists = await Promise.all(scopes.map(async scope => [scope, await loadConversationView(scope, 'deleted')] as const));
      if (current === version.current) {
        setLoaded({ access, chats: Object.fromEntries(lists) });
        setError('');
        setLoading(false);
      }
    } catch (reason) {
      if (current === version.current) {
        setLoaded(undefined);
        setError(reason instanceof Error ? reason.message : 'Recently Deleted chats are unavailable.');
        setLoading(false);
      }
    }
  }, [access]);

  useEffect(() => {
    const requestVersion = version;
    void refresh();
    return () => { requestVersion.current++; };
  }, [refresh, projects, conversations]);

  const chats = loaded?.access === access ? loaded.chats : {};
  const rows = visibleRecoveryItems(recoveryItems(projects, chats), filter, query, sort);

  async function restoreChat(id: string, scope: AccessLevel, key: string) {
    if (actionBusy.current || !recoveryScopes(access).includes(scope)) return;
    actionBusy.current = true;
    setBusy(key); setError('');
    try {
      const timing = await recoveryTimingBlock();
      if (timing) { setError(timing); return; }
      if (!await hydrateConversations(scope)) {
        setError('The chat workspace could not be refreshed safely. Resolve any unsaved work and try again.');
        return;
      }
      const ok = await transitionConversation(id, 'active', scope);
      if (!ok) {
        // The store records the server's refusal; only the clock and expiry refusals get dedicated guidance.
        const after = conversationDurability.get(scope);
        const taken = conversationDurability.takeRefusal(scope);
        const refused = taken || (after.status === 'error' || after.status === 'conflict' ? after.message : '');
        // A definite refusal taken from the store changed nothing, so its own reason replaces the reload hint.
        setError(refused === RESTORE_CLOCK_REFUSAL || refused === RESTORE_EXPIRED_REFUSAL ? refused
          : taken || (await recoveryTimingBlock() ?? 'The chat was not restored. Reload its current state before retrying.'));
        return;
      }
      await refresh();
    } finally { actionBusy.current = false; setBusy(undefined); }
  }

  async function restoreDeletedProject(id: string, includeChats: boolean, key: string) {
    if (actionBusy.current) return;
    actionBusy.current = true;
    setBusy(key); setError('');
    try {
      const timing = await recoveryTimingBlock();
      if (timing) { setError(timing); return; }
      const ok = await restoreProject(id, includeChats);
      if (!ok) {
        setError(await recoveryTimingBlock() ?? 'Project Restore did not complete in this browser. Check the local Supervisor and conversation recovery status.');
        return;
      }
      await refresh();
    } finally { actionBusy.current = false; setBusy(undefined); }
  }

  return <div className="space-y-4">
    <div>
      <h3 className="text-lg font-semibold">Recently Deleted</h3>
      <p className="text-sm text-muted">Recover retained chats and Projects before their Supervisor deadlines.</p>
    </div>
    <div className="flex flex-wrap gap-2" role="tablist" aria-label="Recently Deleted type">
      {([['all', 'All'], ['chat', 'Chats'], ['project', 'Projects']] as const).map(([value, label]) =>
        <Button key={value} role="tab" aria-selected={filter === value} variant={filter === value ? 'secondary' : 'outline'}
          size="sm" onClick={() => setFilter(value)}>{label}</Button>)}
    </div>
    <div className="flex flex-col gap-2 sm:flex-row">
      <Input aria-label="Search Recently Deleted" placeholder="Search names and titles" value={query}
        onChange={event => setQuery(event.target.value)} />
      <select aria-label="Sort Recently Deleted" className="zero-mobile-select h-9 rounded-md border border-border bg-panel px-2 text-sm"
        value={sort} onChange={event => setSort(event.target.value as RecoverySort)}>
        {SORTS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </div>
    {error ? <p role="alert" className="text-sm text-fail">{restoreRefusalGuidance(error === ADMIN_TIME_REQUIRED ? RESTORE_CLOCK_REFUSAL : error,
      access === 'admin' ? 'admin' : 'member')}</p> : null}
    {loading ? <p role="status" className="text-xs text-muted">Loading Recently Deleted chats…</p> : null}
    {rows.length === 0 && !loading && !error ? <p className="py-5 text-sm text-muted">No matching recoverable chats or Projects.</p> : null}
    <div className="space-y-3">
      {rows.map(item => {
        const remaining = recoveryRemaining(item.purgeAfter);
        const parentDeleted = item.kind === 'chat' && projects.some(project => project.id === item.projectId && project.state === 'deleted');
        const duplicateProjectName = projects.filter(project => project.name === (item.kind === 'project' ? item.title : item.projectName)).length > 1;
        return <div key={item.key} className="min-w-0 rounded-lg bg-elevated p-4 shadow-[var(--shadow-border)]">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="break-words font-medium">{item.title}</p>
              <p className="text-xs text-muted">{item.kind === 'chat' ? 'Chat' : 'Project'}
                {item.access && access === 'admin' ? ` · ${item.access} workspace` : ''}</p>
              {item.projectId ? <p className="text-xs text-muted">Project: {item.projectName ?? item.projectId}</p> : null}
              {duplicateProjectName && (item.projectId || item.kind === 'project') ?
                <p className="break-all text-xs text-subtle">Project ID: {item.projectId ?? item.id}</p> : null}
              <p className="text-xs text-muted">Deleted: {deletedDate(item.deletedAt)}</p>
              <p className={cn('text-xs', remaining.tone === 'fail' ? 'text-fail' : remaining.tone === 'warn' ? 'text-warn' : 'text-muted')}>
                Recently Deleted · {remaining.text}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {item.kind === 'chat' && item.access ? <Button size="sm" disabled={!!busy || parentDeleted}
                onClick={() => void restoreChat(item.id, item.access!, item.key)}>Restore chat</Button> : null}
              {item.kind === 'project' ? <>
                <Button size="sm" disabled={!!busy || !item.purgeAfter}
                  onClick={() => void restoreDeletedProject(item.id, true, item.key)}>Restore Project and chats</Button>
                <Button size="sm" variant="outline" disabled={!!busy || !item.purgeAfter}
                  onClick={() => void restoreDeletedProject(item.id, false, item.key)}>Restore Project only</Button>
              </> : null}
            </div>
          </div>
          {parentDeleted ? <p className="mt-2 text-xs text-muted">Restore this Project before restoring its chat individually.</p> : null}
        </div>;
      })}
    </div>
  </div>;
}
