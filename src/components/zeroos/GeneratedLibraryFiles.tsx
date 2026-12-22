import { useEffect, useState } from 'react';
import type { GeneratedDocumentListItem } from '../../../shared/contracts/generatedDocument';
import type { AccessLevel } from '../../lib/zeroos/types';
import { GeneratedDocumentCard } from './GeneratedDocumentCard';
import { DocumentWorkbench } from './DocumentWorkbench';
import { useZeroOS } from '../../lib/zeroos/store';

const API = 'http://127.0.0.1:8787';
async function read<T>(path: string, query: URLSearchParams, signal: AbortSignal): Promise<T> {
  const response = await fetch(`${API}${path}?${query}`, { credentials: 'include', cache: 'no-store', redirect: 'error', signal });
  if (!response.ok) throw new Error('Document unavailable.');
  const body = await response.json() as { ok?: boolean; data: T };
  if (body.ok !== true) throw new Error('Document unavailable.');
  return body.data;
}

export function GeneratedLibraryFiles({ access, query, onCount }: { access: AccessLevel; query: string; onCount?: (count: number) => void }) {
  const [rows, setRows] = useState<GeneratedDocumentListItem[]>([]);
  const [error, setError] = useState(false);
  const [workbench, setWorkbench] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const lifetime = new AbortController();
    void Promise.all((['zeroos', 'zer0'] as const).map(experience =>
      read<GeneratedDocumentListItem[]>('/conversations/generated-documents', new URLSearchParams({ access, experience }), lifetime.signal)))
      .then(result => {
        if (lifetime.signal.aborted) return;
        setRows(result.flat().sort((a, b) => b.createdAt - a.createdAt));
        setError(false);
      })
      .catch(() => { if (!lifetime.signal.aborted) setError(true); });
    return () => lifetime.abort();
  }, [access, refresh]);
  const matches = rows.filter(row => row.name.toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => { onCount?.(matches.length); return () => onCount?.(0); }, [onCount, matches.length]);
  if (!matches.length) return error ? <p role="status" className="mb-3 text-sm text-muted">Created documents are unavailable.</p> : null;
  return <section className="mb-4 rounded-md bg-panel p-3" aria-label="Created documents">
    <h2 className="mb-2 font-semibold">Created documents</h2>
    <ul className="space-y-2">{matches.map(row => {
      const key = JSON.stringify([row.experience, row.conversationId, row.messageId]);
      return <li key={key}>
        <GeneratedDocumentCard file={row} access={access} location={row} />
        {row.workbenchAvailable && <button type="button" className="ml-3 text-sm underline" onClick={() => setWorkbench(key)}>Open in Workbench</button>}
        {row.workbenchAvailable && workbench === key && <DocumentWorkbench access={access}
          source={{ conversationId: row.conversationId, messageId: row.messageId }} onClose={() => setWorkbench(undefined)}
          onSaved={() => { setRefresh(value => value + 1); void useZeroOS.getState().hydrateConversations(access); }} />}
      </li>;
    })}</ul>
    {error && <p role="status" className="text-sm text-muted">Created documents could not be refreshed.</p>}
  </section>;
}
