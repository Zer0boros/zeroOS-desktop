import React, { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { Badge } from '../../src/components/ui/badge';
import { Input } from '../../src/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../src/components/ui/dialog';
import { MemoryCard, MemoryDetail, MemoryTextFields } from '../../src/components/zeroos/presentation/Memory';
import { Button } from '../../src/components/ui/button';
import { PageHeader, Panel } from '../../src/components/zeroos/primitives';
import { PERSONAL_MEMORY_LIMITS as limits, type PersonalMemoryNote, type PersonalMemoryView } from '../../shared/contracts/personalMemory';
import { isPartitionId } from '../../shared/contracts/registeredPrincipals';
import { PersonalRequestError } from '../../client/personalClient';

import {usePersonalTool,type PersonalToolProps} from './usePersonalTool';

const invalid = () => new PersonalRequestError('malformed', 'Memory could not be confirmed. Refresh to try again.');
const count = (value:unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const text = (value:unknown, max:number): value is string => typeof value === 'string' && !!value.trim() && value.length <= max && !/\p{Cs}/u.test(value);

function readNote(raw:unknown):PersonalMemoryNote {
  const value = raw as Partial<PersonalMemoryNote>|null;
  if (!value || !isPartitionId(value.id) || !text(value.title,limits.title) || !text(value.body,limits.body) ||
      !count(value.createdAt) || !count(value.updatedAt) || value.updatedAt < value.createdAt ||
      (value.status !== 'active' && value.status !== 'archived')) throw invalid();
  return {id:value.id, title:value.title, body:value.body, status:value.status, createdAt:value.createdAt, updatedAt:value.updatedAt};
}
export function readPersonalMemory(raw:unknown):PersonalMemoryView {
  const data = raw as Partial<PersonalMemoryView>|null;
  if (!data || !count(data.revision) || !Array.isArray(data.memories) || data.memories.length > limits.notes ||
      data.revision < data.memories.length) throw invalid();
  const memories = data.memories.map(readNote);
  if (new Set(memories.map(note => note.id)).size !== memories.length) throw invalid();
  return {revision:data.revision, memories};
}
type Draft = { id?: string; title: string; body: string; expectedRevision: number };

export function PersonalMemory(props: PersonalToolProps) {
  const { client, admitted } = props;
  const [view, setView] = useState<PersonalMemoryView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [archive, setArchive] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const { status, setStatus, busy, run } = usePersonalTool(props, () => {
    setView(null);
    setDraft(null);
    setSelected('');
    setQuery('');
  });
  const refresh = () => run(async current => {
    const data = await client.read('/memory');
    if (current()) {
      setView(readPersonalMemory(data));
      setDraft(null);
    }
  });
  useEffect(() => { void refresh(); }, []);

  function save(action: 'create' | 'update' | 'archive', input: Draft | { id: string; expectedRevision: number }) {
    void run(async current => {
      const raw = await client.write('/memory/' + action, input);
      if (!current()) return;
      const note = readNote(raw?.memory);
      if (
        !view || raw.revision !== input.expectedRevision + 1 || raw.revision !== view.revision + 1 ||
        (action === 'create' ? view.memories.some(n => n.id === note.id) : note.id !== input.id) ||
        note.status !== (action === 'archive' ? 'archived' : 'active') ||
        ('title' in input && (note.title !== input.title.trim() || note.body !== input.body.trim()))
      ) throw invalid();
      setView({
        revision: raw.revision,
        memories: action === 'create' ? [note, ...view.memories] : view.memories.map(n => n.id === note.id ? note : n),
      });
      setSelected(note.id);
      setQuery('');
      setDraft(null);
      setStatus(action === 'archive' ? 'Memory archived.' : 'Memory saved.');
    });
  }

  const notes = view?.memories.filter(note =>
    (archive || note.status === 'active') &&
    `${note.title} ${note.body}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  ) ?? [];
  const current = notes.find(note => note.id === selected) ?? notes[0];

  return (
    <section className="zero-workspace zero-workspace-page h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 sm:p-6">
      <PageHeader
        kicker="Workspace"
        title="Memory"
        hint="Your private notes on this Mac. Notes are separate from Chat replies."
        actions={
          <>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void refresh()}>
              {draft ? 'Discard edits and refresh' : 'Refresh Memory'}
            </Button>
            <Button
              size="sm"
              disabled={busy || !view || !!draft}
              onClick={() => {
                if (view && admitted()) {
                  setArchive(false);
                  setDraft({ title: '', body: '', expectedRevision: view.revision });
                }
              }}
            >
              <Plus className="size-3.5" />Add memory
            </Button>
          </>
        }
      />
      {status && <p role="status" className="mb-4 text-sm">{status}</p>}
      {!view && (
        <Panel>
          <p className="text-sm text-muted">{busy ? 'Loading Memory…' : 'Memory is unavailable. Refresh to try again.'}</p>
        </Panel>
      )}
      {view && (
        <>
          <div className="zero-workspace-metrics mb-4 grid gap-3 sm:grid-cols-2">
            <Panel>
              <p className="text-xs text-subtle">Active memory</p>
              <p className="mt-1 text-2xl font-semibold">{view.memories.filter(note => note.status === 'active').length}</p>
            </Panel>
            <Panel>
              <p className="text-xs text-subtle">Archived</p>
              <p className="mt-1 text-2xl font-semibold">{view.memories.filter(note => note.status === 'archived').length}</p>
            </Panel>
          </div>
          <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_330px]">
            <div className="min-w-0 space-y-2">
              <div className="zero-workspace-actions flex flex-wrap gap-2">
                <Input
                  className="min-w-0 flex-1"
                  aria-label="Search memory"
                  placeholder="Search memory…"
                  value={query}
                  onChange={event => { if (admitted()) setQuery(event.currentTarget.value); }}
                />
                <Button variant="secondary" size="sm" aria-pressed={archive} onClick={() => setArchive(!archive)}>
                  {archive ? 'Hide archived' : 'Archived'}
                </Button>
              </div>
              {!notes.length && (
                <Panel>
                  <p className="font-medium">
                    {query ? 'No memories match your search.' : view.memories.length ? 'No active memories.' : 'No memories yet.'}
                  </p>
                  <p className="mt-1 text-sm text-muted">
                    {query ? 'Try another search or show archived notes.' : view.memories.length ? 'Show archived notes to read them.' : 'Add a note you want to keep.'}
                  </p>
                </Panel>
              )}
              {notes.map(note => (
                <MemoryCard
                  key={note.id}
                  title={note.title}
                  body={note.body}
                  status={note.status}
                  selected={current?.id === note.id}
                  onSelect={() => { if (admitted()) setSelected(note.id); }}
                />
              ))}
            </div>
            {current && (
              <MemoryDetail
                title={current.title}
                body={current.body}
                badges={<Badge variant={current.status === 'active' ? 'ready' : 'warn'}>{current.status}</Badge>}
              >
                <p className="mt-4 border-t border-border pt-4 text-xs text-muted">
                  Updated: {new Date(current.updatedAt).toLocaleString()}
                </p>
                {current.status === 'active' ? (
                  <div className="mt-5 grid gap-2 sm:grid-cols-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy || !!draft}
                      onClick={() => {
                        if (admitted()) setDraft({ id: current.id, title: current.title, body: current.body, expectedRevision: view.revision });
                      }}
                    >Edit memory</Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy || !!draft}
                      onClick={() => save('archive', { id: current.id, expectedRevision: view.revision })}
                    >Archive memory</Button>
                  </div>
                ) : <p className="mt-4 text-sm text-muted">Archived notes are read-only.</p>}
              </MemoryDetail>
            )}
          </div>
        </>
      )}
      <Dialog open={!!draft} onOpenChange={open => { if (!open && !busy) setDraft(null); }}>
        <DialogContent className="zero-workspace zero-workspace-dialog max-h-[90dvh] overflow-y-auto">
          <DialogTitle>{draft?.id ? 'Edit memory' : 'Add memory'}</DialogTitle>
          <DialogDescription>This note is private to your account. It is not automatically included in Chat.</DialogDescription>
          {draft && (
            <form
              className="mt-5 space-y-4"
              onSubmit={event => { event.preventDefault(); save(draft.id ? 'update' : 'create', draft); }}
            >
              <MemoryTextFields
                title={draft.title}
                body={draft.body}
                disabled={busy}
                titleLimit={limits.title}
                bodyLimit={limits.body}
                onTitle={title => { if (admitted()) setDraft({ ...draft, title }); }}
                onBody={body => { if (admitted()) setDraft({ ...draft, body }); }}
              />
              {status && <p role="status" className="text-sm text-muted">{status}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="secondary" disabled={busy} onClick={() => setDraft(null)}>Cancel</Button>
                <Button type="submit" disabled={busy || !draft.title.trim() || !draft.body.trim()}>
                  {busy ? 'Saving…' : 'Save memory'}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
