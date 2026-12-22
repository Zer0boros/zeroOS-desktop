import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Folder, Plus } from 'lucide-react';
import { canProvision, selectedWorkspace, type NavigationController, type NavigationState } from '../state/presentation';
export function ProjectSelector({ controller, state }: { controller: NavigationController; state: NavigationState }) {
  const [open, setOpen] = useState(false);
  const project = selectedWorkspace(state);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => { if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);
  return <div ref={container} className="zer0-project-selector" onKeyDown={event => { if (event.key === 'Escape') { setOpen(false); event.stopPropagation(); } }}>
    <button type="button" aria-label="Select Project" aria-expanded={open} aria-controls="zer0-project-menu" onClick={() => setOpen(!open)}>
      <Folder size={16} aria-hidden="true" /><span>{project?.label ?? 'Select Project'}</span><ChevronDown size={14} aria-hidden="true" />
    </button>
    {open && <div id="zer0-project-menu" className="zer0-project-menu">
      <strong>Projects</strong>
      {state.workspaces.loading && <p role="status">Loading Projects…</p>}
      {state.workspaces.stale && <p>Last verified list · stale</p>}
      {state.workspaces.error && <p role="alert">{state.workspaces.error.message}</p>}
      {state.workspaces.loaded && !state.workspaces.error && !state.workspaces.items.length && <p>No Projects registered.</p>}
      {state.workspaces.items.map(item => <button key={`${item.kind}:${item.id}`} type="button" aria-pressed={item.id === state.selection.workspaceId}
        disabled={item.kind === 'coding-project' && !canProvision(state)} onClick={() => { setOpen(false); if (item.kind === 'workspace') void controller.selectWorkspace(item.id); else void controller.openWorkspace(item.id); }}>
        <Folder size={15} aria-hidden="true" /><span>{item.label}<small>{item.kind === 'workspace' ? item.workState : 'Approved Coding entry · folder review'}</small></span>
      </button>)}
      {state.workspaces.nextCursor && <button type="button" disabled={state.workspaces.loading || state.workspaces.stale} onClick={() => void controller.loadWorkspaces(true)}>Load more Projects</button>}
      <button type="button" onClick={() => void controller.loadWorkspaces()} disabled={state.workspaces.loading}>Refresh Projects</button>
      <button type="button" disabled={!canProvision(state)} onClick={() => { setOpen(false); void controller.openWorkspace(); }} aria-label="Open Project…" title="Open Project… — select a folder for explicit review (⌘O)"><Plus size={15} aria-hidden="true" />Open Project…<kbd>⌘O</kbd></button>
    </div>}
  </div>;
}
