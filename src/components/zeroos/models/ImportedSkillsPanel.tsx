import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Panel } from '../primitives';
import type { ImportedSkillAction, ImportedSkillView } from '../../../../shared/contracts/importedSkills';
import { boundedJsonRead } from '../../../lib/zeroos/boundedJsonRead';

const endpoint = 'http://127.0.0.1:8787/tools/imported-skills';
const unavailable = 'Imported skills are unavailable.';

async function importedSkillRequest(action?: ImportedSkillAction, signal?: AbortSignal): Promise<ImportedSkillView> {
  const { response, body } = await boundedJsonRead<{ ok: boolean; data?: ImportedSkillView; error?: { message?: string } }>(endpoint, {
    method: action ? 'POST' : 'GET',
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    ...(action ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action) } : {}),
  }, { signal, timeoutMs: action?.action === 'preview' ? 150_000 : 15_000 }, 'Imported skills request');
  if (response.ok && body.ok && body.data) return body.data;
  const message = body.error?.message;
  throw new ImportedSkillRequestError(
    response.status === 409 && typeof message === 'string' && /^[^/\\\x00-\x1f\x7f]{1,180}$/.test(message)
      ? message
      : unavailable,
  );
}

class ImportedSkillRequestError extends Error {}

export function ImportedSkillsPanel() {
  const [view, setView] = useState<ImportedSkillView>({ skills: [] });
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const signalRef = useRef<AbortSignal | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    signalRef.current = controller.signal;
    importedSkillRequest(undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setView(data);
    }).catch(() => {
      if (!controller.signal.aborted) setError(unavailable);
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, []);

  async function update(action: ImportedSkillAction) {
    const signal = signalRef.current;
    if (busy || !signal || signal.aborted) return;
    setBusy(true);
    setError('');
    try {
      const data = await importedSkillRequest(action, signal);
      if (!signal.aborted) setView(data);
    } catch (failure) {
      if (!signal.aborted) setError(failure instanceof ImportedSkillRequestError ? failure.message : unavailable);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  const preview = view.preview;

  return (
    <Panel className="max-w-2xl space-y-4">
      <div className="space-y-2">
        <h2 className="text-xl font-semibold">Imported skills</h2>
        <p className="text-sm">Use approved formatting instructions in generated documents.</p>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void update({ action: 'preview' })}>Choose skill folder…</Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {preview && (
        <div className="space-y-2">
          <h4>{preview.name}</h4>
          <p className="text-sm">Review these SKILL.md instructions before enabling them. Other files stay in the folder.</p>
          <pre tabIndex={0} className="max-h-48 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]" aria-label="Skill instructions">{preview.text}</pre>
          <ul aria-label="Files in the selected folder" className="text-sm [overflow-wrap:anywhere]">
            {preview.entries.map(entry => <li key={entry}>{entry}</li>)}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void update({ action: 'activate', token: preview.token, sha256: preview.sha256 })}>Enable skill</Button>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void update({ action: 'discard-preview', token: preview.token })}>Cancel</Button>
          </div>
        </div>
      )}
      {view.skills.length > 0 && (
        <ul className="space-y-2" aria-label="Saved skills">
          {view.skills.map(skill => (
            <li key={skill.id} className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <strong>{skill.name}</strong>
                {skill.enabled && <p className="text-sm">In your document request, add <code>Use skill: {skill.name}</code> on its own line.</p>}
              </div>
              <div className="flex gap-2">
                <Button type="button" variant="outline" size="sm" disabled={busy} aria-label={(skill.enabled ? 'Disable ' : 'Enable ') + skill.name} onClick={() => void update({ action: 'set-enabled', id: skill.id, enabled: !skill.enabled })}>{skill.enabled ? 'Disable' : 'Enable'}</Button>
                <Button type="button" variant="outline" size="sm" disabled={busy} aria-label={'Remove ' + skill.name} onClick={() => void update({ action: 'remove', id: skill.id })}>Remove</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
