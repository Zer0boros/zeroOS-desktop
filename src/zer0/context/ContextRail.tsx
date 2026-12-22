import type { KeyboardEvent, ReactNode } from 'react';
import { Files, FileDiff, FlaskConical, Folder, LayoutPanelTop, LockKeyhole, Target, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { RegisteredWorkspace } from '../api/productTypes';
import type { NavigationState } from '../state/presentation';
import type { AdmissionReadiness } from '../api/connection';
import type { ActivityState } from '../state/activityController';
import { ObservedProgressCard } from './ObservedProgressCard';
import { SessionCard } from './SessionCard';
import { SingleCallerCard } from './SingleCallerCard';
import { RecordList, recordSummary } from '../surfaces/RecordCards';
import type { RetainedState, RetainedController, RecordKind } from '../state/retainedController';
import type { ContextTab } from '../presentation';

import type { OwnerReviewState } from '../state/ownerReviewController';

interface ContextRailProps {
  owner?: OwnerReviewState;
  onOpenPermissions?: () => void;
  records?: RetainedState;
  recordController?: RetainedController;
  onShowRecords?: (kind: RecordKind) => void;
  onOpenRecord?: (kind: RecordKind, id: string) => void;
  activity?: ActivityState;
  readiness?: AdmissionReadiness | null;
  onChangeRequest?: () => void;
  tab: ContextTab;
  onSelectTab: (tab: ContextTab) => void;
  overlay: boolean;
  onClose: () => void;
  project?: RegisteredWorkspace | null;
  projectPath?: string | null;
  detail?: NavigationState['detail'];
  connection?: NavigationState['connection'];
}
const tabs: ContextTab[] = ['Context', 'Changes', 'Tests', 'Preview'];
function ContextCard({ title, icon: Icon, children }: { title: string; icon: LucideIcon; children: ReactNode }) {
  return <section className="zer0-context-card" aria-label={title}>
    <h3><Icon size={15} aria-hidden="true" />{title}</h3>{children}
  </section>;
}
function moveTab(event: KeyboardEvent<HTMLButtonElement>, tab: ContextTab, onSelect: ContextRailProps['onSelectTab']) {
  const index = tabs.indexOf(tab);
  const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
    : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
    : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
  if (next === null) return;
  event.preventDefault();
  onSelect(tabs[next]);
  document.getElementById(`zer0-tab-${tabs[next]}`)?.focus();
}
export function ContextRail({ tab, onSelectTab, overlay, onClose, project, projectPath, detail, connection, readiness, onChangeRequest, activity, records, recordController, onShowRecords, onOpenRecord, owner, onOpenPermissions }: ContextRailProps) {
  return <aside id="zer0-context" className={`zer0-context ${overlay ? 'is-overlay' : ''}`}
    role={overlay ? 'dialog' : undefined} aria-modal={overlay ? true : undefined} aria-label="Task context" tabIndex={-1}>
    <div className="zer0-context-heading">
      <div className="zer0-context-tabs" role="tablist" aria-label="Context views">
        {tabs.map(value => <button key={value} type="button" role="tab" id={`zer0-tab-${value}`}
          aria-selected={tab === value} aria-controls={`zer0-panel-${value}`} tabIndex={tab === value ? 0 : -1}
          onClick={() => onSelectTab(value)} onKeyDown={event => moveTab(event, value, onSelectTab)}>{value}</button>)}
      </div>
      {overlay && <button type="button" className="zer0-icon-button zer0-context-close" aria-label="Close context" title="Close context" onClick={onClose}><X size={16} /></button>}
    </div>
    <div className="zer0-context-scroll" role="tabpanel" id={`zer0-panel-${tab}`} aria-labelledby={`zer0-tab-${tab}`} tabIndex={0}>
      {tab === 'Context' ? <>
        <ContextCard title="Goal" icon={Target}><p className="zer0-context-request">{detail?.value?.requestText ?? 'No goal available'}</p><span>{detail?.value ? (detail.stale ? 'Last verified request · stale' : 'Canonical request') : 'Select a task to view its request.'}</span>{detail?.value && onChangeRequest && <button type="button" className="zer0-change-request" onClick={onChangeRequest}>Change request</button>}</ContextCard>
        {activity?.executionId && activity.executionId === detail?.value?.executionId && <ObservedProgressCard state={activity} />}
        {project && <ContextCard title="Project" icon={Folder}><p>{project.label} · {project.workState}</p><span>{projectPath ?? 'Canonical path not supplied in this view.'}</span>{project.workState !== 'available' && <span>Task history remains available for review.</span>}</ContextCard>}
        {project && <ContextCard title="Permissions" icon={LockKeyhole}><p>{owner?.permissions.value ? `${owner.permissions.value.grants.items.filter(g => g.revokedAt === null).length} active / ${owner.permissions.value.grants.items.filter(g => g.revokedAt !== null).length} revoked loaded${owner.permissions.value.grants.nextCursor ? ' · more available' : ''}` : `Existing Project grants: ${project.grantCount}`}</p><span>{owner?.permissions.value ? `PE revision ${owner.permissions.value.peRevision}${owner.permissions.stale ? ' · stale' : ''} · CHECK profiles ${owner.permissions.value.profileAvailability}` : 'Scope details have not been read.'}</span>{onOpenPermissions && <button type="button" onClick={onOpenPermissions}>Inspect permissions</button>}</ContextCard>}
        {records?.executionId && <>{(['writes','checks','evidence'] as const).map(kind => records[kind].loaded && !records[kind].items.length && !records[kind].error && !records[kind].loading && !records[kind].stale ? <div className="zer0-context-empty" key={kind}><span>{recordSummary(records,kind)}</span><button type="button" onClick={()=>onShowRecords?.(kind)}>Inspect {kind==='writes'?'Changes':kind==='checks'?'CHECK':'Evidence'}</button></div> : <ContextCard key={kind} title={kind === 'writes' ? 'Changes' : kind === 'checks' ? 'Tests / CHECK' : 'Evidence'} icon={kind === 'writes' ? FileDiff : kind === 'checks' ? FlaskConical : Files}><p>{recordSummary(records, kind)}</p><span>{kind === 'checks' ? 'Historical CHECK jobs · freshness unverified' : kind === 'writes' ? 'Historical WRITE receipts' : 'Retained text / directory evidence'}</span><button type="button" onClick={() => onShowRecords?.(kind)}>Inspect {kind === 'writes' ? 'Changes' : kind === 'checks' ? 'CHECK jobs' : 'Evidence'}</button></ContextCard>)}</>}
        <SingleCallerCard detail={detail}/>
        <SessionCard detail={detail} activity={activity} connection={connection}/>
      </> : (tab === 'Changes' || tab === 'Tests') && records?.executionId && recordController && onOpenRecord ? <RecordList kind={tab === 'Changes' ? 'writes' : 'checks'} state={records} controller={recordController} onOpen={onOpenRecord} />
        : tab === 'Preview' && records?.executionId ? <ContextCard title="Preview" icon={LayoutPanelTop}><p>{records.detail ? `${records.detail.kind} · ${records.detail.loading ? 'reading' : records.detail.stale ? 'stale' : 'retained source selected'}` : 'No retained content selected'}</p><span>Historical text, directory and before/after content only.</span><button type="button" onClick={() => onShowRecords?.(records.detail?.kind ?? 'evidence')}>Inspect retained content</button></ContextCard>
        : tab === 'Changes'  ? <ContextCard title="Changes" icon={FileDiff}><p>Changes unavailable</p><span>Retained write comparisons will appear here when connected to a task.</span></ContextCard>
        : tab === 'Tests' ? <ContextCard title="Tests / CHECK" icon={FlaskConical}><p>CHECK results unavailable</p><span>No CHECK receipts have been read. Test status is unknown.</span></ContextCard>
          : <ContextCard title="Preview" icon={LayoutPanelTop}><p>Retained preview unavailable</p><span>No retained content selected. Live application preview is not available.</span></ContextCard>}
    </div>
  </aside>;
}
