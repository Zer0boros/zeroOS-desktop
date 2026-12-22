import type {NavigationState} from './presentation';
import type {TaskState} from './taskController';
import type {OwnerReviewState} from './ownerReviewController';
import type {RecentActivityState} from './recentActivityController';
export interface QuitProjection {version:1;taskActive:boolean;taskAwaitingAccess:boolean;taskStatusUnknown:boolean;sendUnconfirmed:boolean;actionUnconfirmed:boolean;unsentDraft:boolean}
/** Observed executions only, session-local. Lost freshness never establishes terminal work. */
export class QuitStatusTracker {
  private observed=new Map<string,'active'|'access'|'unknown'>();
  private terminal=new Set<string>();
  project(nav:NavigationState,task:TaskState,owner:OwnerReviewState,recent:RecentActivityState):QuitProjection {
    const authenticated=nav.connection.status==='online';
    const operational=authenticated&&['ready','active'].includes(nav.connection.observation?.lifecycle??'');
    for(const id of this.observed.keys())this.observed.set(id,'unknown');
    if(authenticated)for(const history of Object.values(nav.histories))if(history.loaded&&!history.stale&&!history.loading&&!history.error)for(const row of history.items)if(row.executionId&&row.phase==='terminal'&&row.publicationAcknowledged){this.terminal.add(row.executionId);this.observed.delete(row.executionId);}
    const detail=nav.detail.value;
    const fresh=authenticated&&!nav.detail.stale&&!nav.detail.loading&&!nav.detail.error&&detail?.executionId===nav.selection.executionId&&detail.threadId===nav.selection.threadId;
    if(fresh&&detail){
      const access=detail.pendingAccess as {state?:string;decision?:string|null}|null;
      if(detail.historyInert){this.terminal.add(detail.executionId);this.observed.delete(detail.executionId);}
      else if(access?.state==='pending'&&!access.decision)this.observed.set(detail.executionId,'access');
      else if(detail.phase==='terminal'&&detail.publicationAcknowledged){this.terminal.add(detail.executionId);this.observed.delete(detail.executionId);}
      else if(detail.phase!=='terminal')this.observed.set(detail.executionId,operational&&detail.live?'active':'unknown');
    }
    const id=task.descriptor?.executionId;
    if(task.phase==='admitted'&&id&&!this.terminal.has(id)&&this.observed.get(id)!=='access')this.observed.set(id,operational&&task.descriptor?.bindingValid&&!nav.detail.stale?'active':'unknown');
    if(operational)for(const [id,working] of Object.entries(recent.working))if(working&&!this.terminal.has(id))this.observed.set(id,'active');
    const values=[...this.observed.values()];
    return {version:1,taskActive:values.includes('active'),taskAwaitingAccess:values.includes('access'),taskStatusUnknown:values.includes('unknown'),sendUnconfirmed:task.phase==='pending'||task.phase==='uncertain',actionUnconfirmed:['pending','uncertain'].includes(task.stop.phase)||['pending','uncertain'].includes(owner.action.phase)||['confirming','uncertain'].includes(owner.recovery.phase),unsentDraft:nav.draft.trim()!==''};
  }
}
