import React, { useEffect, useRef, useState } from 'react';
import { GENERATED_DOCUMENT_LABELS, GENERATED_DOCUMENT_MIME, type GeneratedDocument, type GeneratedDocumentLocation } from '../../../shared/contracts/generatedDocument';
import type { AccessLevel } from '../../lib/zeroos/types';
import { boundedJsonRead } from '../../lib/zeroos/boundedJsonRead';

type CardFile = Omit<GeneratedDocument, 'data'>;
const endpoint = 'http://127.0.0.1:8787/conversations/generated-document';
const sizeFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

export function GeneratedDocumentCard({ file, access, location }: { file: CardFile; access: AccessLevel; location: GeneratedDocumentLocation }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | undefined>(undefined);
  const { experience, conversationId, messageId } = location;
  useEffect(() => {
    setBusy(false);
    setError('');
    return () => { pending.current?.abort(); pending.current = undefined; };
  }, [access, experience, conversationId, messageId, file.sha256]);

  async function act(action: 'open' | 'download') {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      if (action === 'open') {
        const response = await fetch(`${endpoint}/open?experience=${experience}`, {
          method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'error', signal: controller.signal,
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ access, conversationId, messageId, sha256: file.sha256 }),
        });
        if (!response.ok) throw new Error('Open failed');
      } else {
        const params = new URLSearchParams({ access, experience, conversationId, messageId });
        const { response, body } = await boundedJsonRead<{ ok: boolean; data?: GeneratedDocument }>(`${endpoint}?${params}`,
          { credentials: 'include', cache: 'no-store', redirect: 'error' }, { signal: controller.signal, timeoutMs: 15_000 }, 'Document download');
        const downloaded = body.data;
        if (!response.ok || !body.ok || !downloaded || downloaded.sha256 !== file.sha256 || downloaded.sizeBytes !== file.sizeBytes ||
            downloaded.format !== file.format || downloaded.name !== file.name || typeof downloaded.data !== 'string' ||
            downloaded.data.length !== 4 * Math.ceil(file.sizeBytes / 3)) throw new Error('Document changed');
        const bytes = Uint8Array.from(atob(downloaded.data), char => char.charCodeAt(0));
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
        if (bytes.length !== file.sizeBytes || Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') !== file.sha256) throw new Error('Document changed');
        controller.signal.throwIfAborted();
        const url = URL.createObjectURL(new Blob([bytes], { type: GENERATED_DOCUMENT_MIME[file.format] }));
        try {
          const link = document.createElement('a');
          link.href = url;
          link.download = file.name;
          link.click();
        } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
      }
    } catch {
      if (!controller.signal.aborted) setError(action === 'open' ? 'Could not open the document. Try Download.' : 'Could not download the document.');
    } finally {
      if (pending.current === controller) { pending.current = undefined; setBusy(false); }
    }
  }
  const label = GENERATED_DOCUMENT_LABELS[file.format];
  const size = file.sizeBytes < 1024 ? `${file.sizeBytes} B` : `${sizeFormat.format(file.sizeBytes / 1024)} KB`;
  return <div className="zero-chat-attachment mt-2 grid max-w-full min-w-0 gap-1 rounded-md bg-panel px-3 py-2 text-sm" data-transcript-noncontent="" aria-busy={busy}>
    <div className="flex min-w-0 items-center gap-2">
      <span className="shrink-0 rounded border border-border px-1.5 text-xs text-muted">{label}</span>
      <span className="min-w-0 truncate font-medium" title={file.name}>{file.name}</span>
    </div>
    <div className="flex items-center gap-1.5 whitespace-nowrap text-xs text-muted">
      <span>{size}</span><span aria-hidden="true">·</span>
      <button type="button" className="underline" aria-label={`Open ${file.name}`} disabled={busy} onClick={() => void act('open')}>Open</button>
      <span aria-hidden="true">·</span>
      <button type="button" className="underline" aria-label={`Download ${file.name}`} disabled={busy} onClick={() => void act('download')}>Download</button>
    </div>
    {error && <span role="status">{error}</span>}
  </div>;
}
