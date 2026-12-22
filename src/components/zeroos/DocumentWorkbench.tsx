import { useEffect, useRef, useState } from 'react';
import { GENERATED_DOCUMENT_LABELS, GENERATED_DOCUMENT_MIME, type GeneratedDocumentEntry, type GeneratedDocumentFormat, type GeneratedDocumentLocation } from '../../../shared/contracts/generatedDocument';
import type { AccessLevel } from '../../lib/zeroos/types';
import { GeneratedDocumentCard } from './GeneratedDocumentCard';

export type DocumentWorkbenchSource = { conversationId: string; messageId: string; attachmentId?: string };
type Props = { access: AccessLevel; source: DocumentWorkbenchSource; onSaved?: () => void; onClose?: () => void };
type Draft = { name: string; title: string; text: string; sha256: string; revision: number };
type FileVersion = { file: GeneratedDocumentEntry; location: GeneratedDocumentLocation; revision: number };
const endpoint = 'http://127.0.0.1:8787/conversations/document-workbench';

async function submit<T>(operation: 'inspect' | 'save', body: object, signal: AbortSignal): Promise<T> {
  const response = await fetch(`${endpoint}/${operation}?experience=zeroos`, {
    method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const result = await response.json() as { ok?: boolean; data?: T; error?: { message?: string } };
  if (!response.ok || result.ok !== true || !result.data) {
    const message = result.error?.message ?? '';
    throw new Error(/^(The (?:Workbench|source|document|edited|rendered)|Restore )[^/\\\r\n]{1,180}$/.test(message)
      ? message : operation === 'save' ? 'Could not save a new version. Inspect the source and try again.' : 'Could not inspect the selected document.');
  }
  return result.data;
}

function Editor({ access, source, onSaved, onClose }: Props) {
  const [draft, setDraft] = useState<Draft>();
  const [version, setVersion] = useState<FileVersion>();
  const [format, setFormat] = useState<GeneratedDocumentFormat>('docx');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), []);

  async function run(operation: 'inspect' | 'save') {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    const body = { access, ...source };
    try {
      if (operation === 'inspect') {
        const result = await submit<Draft>('inspect', body, controller.signal);
        if (controller.signal.aborted) return;
        setDraft(result);
        const ext = result.name.toLowerCase().split('.').at(-1) ?? '';
        setFormat(Object.hasOwn(GENERATED_DOCUMENT_MIME, ext) ? ext as GeneratedDocumentFormat : 'docx');
      } else if (draft) {
        const result = await submit<FileVersion>('save', { ...body, expectedRevision: draft.revision,
          sha256: draft.sha256, title: draft.title, text: draft.text, format }, controller.signal);
        if (controller.signal.aborted) return;
        setDraft({ ...draft, revision: result.revision });
        setVersion(result);
        onSaved?.();
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'The Workbench request failed.');
    } finally {
      pending.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <section className="space-y-3 rounded-md bg-panel p-3" aria-label="Document Workbench" aria-busy={busy}>
    <div className="flex items-center justify-between gap-3">
      <h2 className="font-semibold">Document Workbench</h2>
      {onClose && <button className="text-sm underline" type="button" onClick={onClose}>Close workbench</button>}
    </div>
    {!draft ? <button type="button" className="underline" disabled={busy} onClick={() => void run('inspect')}>Inspect source</button> : <>
      <p className="text-sm text-muted">Source {draft.name}</p>
      <label className="block text-sm">Title<input className="mt-1 block w-full rounded border border-border bg-surface p-2"
        disabled={busy} maxLength={110} value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
      <label className="block text-sm">Extracted text<textarea className="mt-1 block min-h-48 w-full resize-y rounded border border-border bg-surface p-2"
        disabled={busy} maxLength={20_000} value={draft.text} onChange={event => setDraft({ ...draft, text: event.target.value })} /></label>
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-sm">Save as <select className="ml-1" value={format} disabled={busy} onChange={event => setFormat(event.target.value as GeneratedDocumentFormat)}>
          {(Object.keys(GENERATED_DOCUMENT_LABELS) as GeneratedDocumentFormat[]).map(value => <option key={value} value={value}>{GENERATED_DOCUMENT_LABELS[value]}</option>)}
        </select></label>
        <button className="text-sm underline" type="button" disabled={busy || !draft.title.trim() || !draft.text.trim()}
          onClick={() => void run('save')}>Save a new version</button>
      </div>
    </>}
    {busy && <p className="text-sm text-muted" role="status">{draft ? 'Saving the new version…' : 'Reading the document…'}</p>}
    {error && <p className="text-sm" role="alert">{error}</p>}
    {version && <GeneratedDocumentCard key={version.location.messageId} file={version.file} access={access} location={version.location} />}
  </section>;
}

export function DocumentWorkbench(props: Props) {
  const { access, source } = props;
  return <Editor key={JSON.stringify([access, source.conversationId, source.messageId, source.attachmentId])} {...props} />;
}
