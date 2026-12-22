import type { CheckDetail, RecoveryCheck, RecoveryConfirm, RecoveryTicket, RecoveryReceipt, AccessBody, ExecutionDetail, GrantBody, GrantDraft, PendingAccess, PermissionGrant, PermissionView, RevokeBody } from '../api/productTypes';
import { ProductClient, ProductClientError, productFailure } from '../api/productClient';
import { selectedWorkspace, type NavigationController } from './presentation';
const digest = (v: unknown) => typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
const integer = (v: unknown): v is number => typeof v==='number' && Number.isSafeInteger(v) && v>=0;
const same = (a: unknown,b: unknown) => JSON.stringify(a)===JSON.stringify(b);
export function pendingAccess(detail: ExecutionDetail | null): PendingAccess | null {
  const a=detail?.pendingAccess as PendingAccess | null;
  return a && typeof a.requestId==='string' && a.executionId===detail?.executionId && typeof a.relativePath==='string' && typeof a.reason==='string' && ['read','edit','create','check'].includes(a.operation) && ['file','subtree'].includes(a.extent) && ['pending','accepted','declined'].includes(a.state) && integer(a.peRevision) && integer(a.sourcePeRevision) && typeof a.acknowledged==='boolean' && typeof a.acknowledgementPending==='boolean' && typeof a.completionPending==='boolean' && [null,'accept','decline'].includes(a.decision) ? a : null;
}
export function normalAccessReason(detail: ExecutionDetail | null, decision: 'accept' | 'decline'): string | null {
  const a=pendingAccess(detail);
  if(!detail || !a)return 'Retained ACCESS source unavailable.';
  if(detail.phase!=='terminal' || detail.outcome!=='awaiting_access' || !detail.publicationAcknowledged) return 'Recovery unavailable in this session. Normal publication is not established. This request may still belong to the running zeroOS process. Restart zeroOS/ZER0, then review recovery. No task resumes automatically.';
  if(a.decision) return a.decision!==decision ? 'A durable decision already exists; only that same decision may be completed.' : a.acknowledgementPending || a.completionPending || !a.acknowledged ? null : 'The recorded decision is already acknowledged and complete.';
  if(a.state!=='pending' || a.acknowledged)return 'The stored request is not a fresh pending decision.';
  if(decision==='accept') {
    if(detail.scopeBlocked || detail.workspaceIsolated)return 'Project blocked or isolated; fresh acceptance is unavailable.';
    if(a.operation==='check')return 'Fresh CHECK ACCESS acceptance is unavailable: one requested extent cannot cover the fixed profile root inputs. Review CHECK permissions separately.';
    const p=a.decisionPreview;
    if(!p || !integer(p.peRevision) || p.peRevision!==a.peRevision || !digest(p.previewDigest) || !same(p.operations,[a.operation]) || !same(p.scopes,[{id:a.requestId,kind:a.extent,path:a.relativePath}]) || !same(p.checkProfiles,[]))return 'A current verified server decision preview is required. Refresh the task.';
  }
  return null;
}
export function grantDraftReason(d: GrantDraft, v: PermissionView): string | null {
  if(!d.operations.length || d.operations.length>4 || new Set(d.operations).size!==d.operations.length || !d.operations.every(o=>['read','edit','create','check'].includes(o)))return 'Select explicit operations.';
  if(!d.scopes.length || d.scopes.length>32 || new Set(d.scopes.map(s=>s.id)).size!==d.scopes.length || d.scopes.some(s=>!s.id || !['file','subtree'].includes(s.kind) || !s.path || s.path.length>1024 || s.path.startsWith('/') || /^[A-Za-z]:/.test(s.path) || /[\\*?\[\]{}\x00-\x1f\x7f]/.test(s.path) || s.path.split('/').some(p=>!p || ['.','..','.git'].includes(p))))return 'Choose 1–32 file/subtree scopes with exact Project-relative paths. Root, wildcard, absolute and .git paths are not accepted for new caller grants.';
  if(d.operations.includes('check') ? !d.checkProfiles.length || d.checkProfiles.length>2 : d.checkProfiles.length!==0)return 'CHECK requires an explicitly selected fixed profile; other operations do not use CHECK profiles.';
  if(new Set(d.checkProfiles.map(p=>p.id)).size!==d.checkProfiles.length || d.checkProfiles.some(p=>v.profileAvailability!=='available' || !v.profiles.some(f=>f.available&&f.id===p.id&&f.revision===p.revision&&f.sha256===p.sha256) || !p.inputScopeIds.length || new Set(p.inputScopeIds).size!==p.inputScopeIds.length || !p.inputScopeIds.every(id=>d.scopes.some(s=>s.id===id))))return 'Select available fixed CHECK profiles and their explicit input scopes from this current read.';
  return null;
}
interface Origin { key: string; context: number; session: number; workspaceId: string; rootBinding: string; executionId: string | null }
export interface RecoveryReviewBinding { input:RecoveryCheck;ticket:RecoveryTicket;origin:Origin;source:string;check:CheckDetail|null;retry:boolean }
interface RecoveryAttempt { review:RecoveryReviewBinding;body:RecoveryConfirm }
export interface RecoveryState { unresolved:boolean; phase:'idle'|'checking'|'review'|'confirming'|'confirmed'|'uncertain'|'unavailable';review:RecoveryReviewBinding|null;attempt:RecoveryAttempt|null;receipt:RecoveryReceipt|null;message:string|null;observation:CheckDetail|null }
const recoveryActions:Record<RecoveryCheck['kind'],string[]>={workspace:['continue_from_verified_current_files','keep_workspace_isolated'],'check-job':['resolve','isolate'],caller:['settle_inert','decline_access','complete_access']};
function validRecoveryTicket(t:RecoveryTicket,input:RecoveryCheck,now:number){
  return !!t&&typeof t.reviewId==='string'&&!!t.reviewId&&t.kind===input.kind&&t.targetId===input.targetId&&integer(t.expiresAt)&&t.expiresAt>now&&t.expiresAt<=8640000000000000&&Array.isArray(t.actions)&&t.actions.every(a=>recoveryActions[input.kind].includes(a))&&new Set(t.actions).size===t.actions.length&&Array.isArray(t.consequences)&&t.consequences.length===t.actions.length&&t.consequences.every(c=>typeof c==='string')&&!!t.summary&&typeof t.summary.originalState==='string'&&typeof t.summary.effectiveState==='string'&&[true,false,null].includes(t.summary.live)&&typeof t.summary.workspaceIsolated==='boolean'&&typeof t.summary.checkBlocked==='boolean';
}
export type OwnerReview = ({kind:'grant';body:GrantBody} | {kind:'revoke';body:RevokeBody;grant:PermissionGrant} | {kind:'access';body:AccessBody;request:PendingAccess;completion:boolean}) & {origin:Origin;source:string;retry:boolean};
interface Action { phase:'idle'|'pending'|'uncertain'|'confirmed'|'refused'; descriptor:OwnerReview|null; bindingValid:boolean }
export interface OwnerReviewState { recovery: RecoveryState; open:boolean; permissions:{value:PermissionView|null;loading:boolean;stale:boolean;error:ProductClientError|null}; review:OwnerReview|null; action:Action; message:string|null }
const empty=()=>({value:null,loading:false,stale:false,error:null});
function viewValid(v: PermissionView, workspaceId: string, rootBinding: string) {
  return !!v && v.workspaceId===workspaceId && v.rootBinding===rootBinding && digest(v.rootBinding) && integer(v.peRevision) && ['available','unavailable'].includes(v.profileAvailability) && Array.isArray(v.profiles) && v.profiles.length<=2 && v.profiles.every(p=>typeof p.id==='string'&&integer(p.revision)&&digest(p.sha256)&&typeof p.available==='boolean'&&['tests','typecheck'].includes(p.checkKind)) && !!v.grants && Array.isArray(v.grants.items) && v.grants.items.length<=25 && (v.grants.nextCursor===null || typeof v.grants.nextCursor==='string') && v.grants.items.every(g=>g&&typeof g.id==='string'&&['caller','workspace'].includes(g.source)&&integer(g.revision)&&Array.isArray(g.operations)&&g.operations.every(o=>['read','edit','create','check'].includes(o))&&Array.isArray(g.scopes)&&g.scopes.every(s=>s&&['root','file','subtree'].includes(s.kind)&&typeof s.path==='string')&&Array.isArray(g.checkProfiles)&&integer(g.grantedAt)&&(g.revokedAt===null||integer(g.revokedAt))) && new Set(v.grants.items.map(g=>g.id)).size===v.grants.items.length;
}
const shape = (g: GrantDraft | PermissionGrant) => ({operations:[...g.operations].sort(),scopes:[...g.scopes].sort((a,b)=>String(a.id).localeCompare(String(b.id))),checkProfiles:g.checkProfiles.map(p=>({...p,inputScopeIds:[...p.inputScopeIds].sort()})).sort((a,b)=>a.id.localeCompare(b.id))});
/** Transient review/receipt coordination only. PE/Coding remain the canonical owners. */
export class OwnerReviewController {
  private state:OwnerReviewState={recovery:{unresolved:false,phase:'idle',review:null,attempt:null,receipt:null,message:null,observation:null},open:false,permissions:empty(),review:null,action:{phase:'idle',descriptor:null,bindingValid:true},message:null};
  private listeners=new Set<()=>void>();private unsubscribe:(()=>void)|null=null;private key='';private session=0;private connection='idle';private version=0;private reviewVersion=0;private abort:AbortController|null=null;
  constructor(private readonly navigation:NavigationController,private readonly product=new ProductClient(),private readonly grantId=()=>`cg_${crypto.randomUUID()}`,private readonly now=Date.now,private readonly recoveryId:()=>string=()=>crypto.randomUUID()){}
  private recoveryVersion=0;private recoveryBusy=false;private recoveryTimer:ReturnType<typeof setTimeout>|null=null;
  private recoveryTarget:string|null=null;
  getSnapshot=()=>this.state;
  subscribe=(l:()=>void)=>{this.listeners.add(l);return()=>{this.listeners.delete(l);};};
  private update(p:Partial<OwnerReviewState>){this.state={...this.state,...p};this.listeners.forEach(l=>l());}
  private origin():Origin|null {const n=this.navigation.getSnapshot(),p=selectedWorkspace(n);return p?{key:JSON.stringify([p.id,p.rootBinding,n.selection.threadId,n.selection.executionId]),context:this.navigation.getAdmissionContext(),session:this.session,workspaceId:p.id,rootBinding:p.rootBinding,executionId:n.selection.executionId}:null;}
  private sameOrigin(o:Origin){return this.origin()?.key===o.key;}
  private bound(o:Origin){const current=this.origin();return !!current&&current.key===o.key&&current.context===o.context&&current.session===o.session;}
  private observe=()=>{
    const n=this.navigation.getSnapshot();if(n.connection.status==='loading'&&this.connection!=='loading')this.session++;this.connection=n.connection.status;
    const origin=this.origin(),key=origin?.key??'';
    const projectChanged=this.state.permissions.value?.workspaceId!==origin?.workspaceId || this.state.permissions.value?.rootBinding!==origin?.rootBinding;
    if(key!==this.key || n.connection.status!=='online' || n.workspaces.stale&&!n.workspaces.loading || n.detail.stale&&!n.detail.loading) {
      this.key=key;this.reviewVersion++;this.abort?.abort();this.abort=null;this.version++;
      const d=this.state.action.descriptor;
      this.update({review:null,...(projectChanged?{open:false,permissions:empty()}:{permissions:{...this.state.permissions,loading:false,stale:true}}),...(d&&!this.bound(d.origin)?{action:{...this.state.action,bindingValid:false}}:{})});
    }
    this.observeRecovery();
    const r=this.state.review;
    if(r && (!this.bound(r.origin) || r.kind!=='access' && !!pendingAccess(n.detail.value) && pendingAccess(n.detail.value)!.peRevision>r.body.expectedRevision || r.kind==='access'&&!same(pendingAccess(n.detail.value),r.request)))this.update({review:null,message:'Review invalidated by changed context, revision or request. Read and review again.'});
  };
  attach=()=>{if(this.unsubscribe)return;this.unsubscribe=this.navigation.subscribe(this.observe);this.observe();};
  dispose=()=>{this.cancelRecovery();this.reviewVersion++;this.unsubscribe?.();this.unsubscribe=null;this.abort?.abort();this.abort=null;this.version++;this.update({review:null,permissions:{...this.state.permissions,loading:false,stale:true}});};
  private commonReason(){const n=this.navigation.getSnapshot(),p=selectedWorkspace(n);return n.connection.status!=='online'||!n.connection.observation?.serviceAdmissionOpen?'Backend offline or lifecycle unavailable.':!p||n.workspaces.stale?'Choose a fresh registered Project.':null;}
  permissionsReason=()=>this.commonReason()??(!this.freshView()?'Refresh permissions before review.':null);
  actionReason=()=>this.recoveryBusy?'Recovery inspection or confirmation is pending.':this.state.recovery.unresolved?'Recovery outcome is not confirmed. Inspect canonical state and review recovery.':this.state.action.phase==='pending'?'A permission/ACCESS decision is pending.':this.state.action.phase==='uncertain'?'Permission/ACCESS outcome is unconfirmed. Inspect its canonical state before admission.':null;
  async openPermissions(){this.attach();this.update({open:true});await this.load();}
  closePermissions=()=>{this.reviewVersion++;this.update({open:false,review:null});};
  cancelReview=()=>{this.reviewVersion++;this.update({review:null});};
  async load(more=false):Promise<void>{
    this.attach();const o=this.origin(),n=this.navigation.getSnapshot();if(!o||n.connection.status!=='online')return;
    const old=this.state.permissions,v=old.value;if(old.loading || more&&(!v?.grants.nextCursor||old.stale))return;
    this.abort?.abort();const abort=new AbortController(),version=++this.version;this.abort=abort;this.update({permissions:{...old,loading:true,error:null},...(!more?{review:null}:{})});
    try {const value=await this.product.permissions(o.workspaceId,more?v!.grants.nextCursor:null,abort.signal);if(version!==this.version||!this.bound(o))return;if(!viewValid(value,o.workspaceId,o.rootBinding))throw new ProductClientError('SOURCE_UNAVAILABLE');
      if(more && (value.peRevision!==v!.peRevision || !same(value.profiles,v!.profiles) || value.grants.nextCursor===v!.grants.nextCursor))throw new ProductClientError('STALE_VIEW');
      const merged=more?{...value,grants:{...value.grants,items:[...v!.grants.items,...value.grants.items]}}:value;if(new Set(merged.grants.items.map(g=>g.id)).size!==merged.grants.items.length)throw new ProductClientError('SOURCE_UNAVAILABLE');
      this.update({permissions:{value:merged,loading:false,stale:false,error:null}});this.reconcile();
    }catch(error){if(version!==this.version||!this.bound(o))return;const e=productFailure(error);this.update({review:null,permissions:{...old,loading:false,stale:true,error:e}});if(more&&['STALE_VIEW','INVALID_REQUEST'].includes(e.code)){this.abort=null;await this.load();}}
    finally{if(this.abort===abort)this.abort=null;}
  }
  private freshView(){const p=this.state.permissions,o=this.origin();return o&&p.value?.workspaceId===o.workspaceId&&p.value.rootBinding===o.rootBinding&&!p.stale&&!p.loading&&!p.error?p.value:null;}
  async reviewGrant(draft:GrantDraft){this.attach();if(this.commonReason()||this.actionReason())return;const start=this.origin(),reviewVersion=this.reviewVersion;await this.load();const o=this.origin(),v=this.freshView();if(reviewVersion!==this.reviewVersion||!start||!this.bound(start)||!o||!v)return;
    const reason=grantDraftReason(draft,v);if(reason||selectedWorkspace(this.navigation.getSnapshot())?.workState!=='available'){this.update({message:reason??'Project blocked or isolated; new grants unavailable.'});return;}
    const body:GrantBody={workspaceId:o.workspaceId,grantId:this.grantId(),expectedRevision:v.peRevision,rootBinding:v.rootBinding,...structuredClone(draft),confirm:true};this.update({review:{kind:'grant',body,origin:o,source:JSON.stringify([v.peRevision,v.rootBinding,v.profiles]),retry:false},message:null});
  }
  async reviewRevoke(id:string){this.attach();if(this.commonReason()||this.actionReason())return;const before=this.freshView(),g=before?.grants.items.find(g=>g.id===id),start=this.origin(),reviewVersion=this.reviewVersion;if(!g||g.source!=='caller'||g.revokedAt!==null||!start)return;await this.load();const v=this.freshView();if(reviewVersion!==this.reviewVersion)return;if(!v||!this.bound(start)||v.peRevision!==before!.peRevision){this.update({message:'Permission revision changed. Refresh and review the grant again.'});return;}
    this.update({review:{kind:'revoke',body:{workspaceId:start.workspaceId,grantId:id,expectedRevision:v.peRevision,confirm:true},grant:structuredClone(g),origin:start,source:JSON.stringify([v.peRevision,v.rootBinding,v.profiles]),retry:false},message:null});
  }
  accessReason(decision:'accept'|'decline'){const n=this.navigation.getSnapshot(),d=n.detail.value,t=n.threads.items.find(t=>t.id===n.selection.threadId);return this.commonReason()??(n.detail.loading||n.detail.stale||n.detail.error||!d||d.executionId!==n.selection.executionId||t?.lastExecutionId!==d.executionId||n.threads.stale?'Refresh the latest task before an ACCESS decision.':normalAccessReason(d,decision));}
  async reviewAccess(decision:'accept'|'decline'){this.attach();if(this.recoveryBusy||this.state.recovery.unresolved||this.state.action.phase==='pending'||this.commonReason())return;const o=this.origin(),reviewVersion=this.reviewVersion;if(!o?.executionId)return;await this.navigation.selectExecution(o.executionId);if(reviewVersion!==this.reviewVersion||!this.bound(o))return;const reason=this.accessReason(decision),a=pendingAccess(this.navigation.getSnapshot().detail.value);if(reason||!a){this.update({message:reason});return;}
    const old=this.state.action;if(old.phase==='uncertain' && (old.descriptor?.kind!=='access'||old.descriptor.body.requestId!==a.requestId||old.descriptor.body.decision!==decision||!a.decision)){this.update({message:'Outcome unconfirmed. Refresh or review the same frozen action first.'});return;}
    const completion=!!a.decision,body:AccessBody={requestId:a.requestId,decision,expectedRevision:a.peRevision,previewDigest:decision==='accept'&&!completion?a.decisionPreview!.previewDigest:null,confirm:true};this.update({review:{kind:'access',body,request:structuredClone(a),completion,origin:o,source:JSON.stringify(a),retry:false},message:null});
  }
  confirmReason(){if(this.recoveryBusy||this.state.recovery.unresolved)return 'Inspect the pending recovery outcome first.';const r=this.state.review;if(!r)return 'Nothing to review right now.';if(this.state.action.phase==='pending')return 'Decision pending.';if(this.commonReason()||!this.bound(r.origin))return this.commonReason()??'Review context changed.';
    if(r.kind==='access')return r.retry?null:this.accessReason(r.body.decision)??(!same(pendingAccess(this.navigation.getSnapshot().detail.value),r.request)?'ACCESS source changed.':null);
    const v=this.freshView();return !v?'Refresh permission state.':!r.retry&&r.source!==JSON.stringify([v.peRevision,v.rootBinding,v.profiles])?'Permission revision or profiles changed. Review again.':null;
  }
  async confirm(){const r=this.state.review;if(!r||this.confirmReason())return;this.update({review:null,action:{phase:'pending',descriptor:r,bindingValid:true},message:'Your decision pending · not yet verified.'});let posted=false;
    try {
      if(r.kind==='access') {const d=await this.product.execution(r.origin.executionId!),a=pendingAccess(d);if(!this.bound(r.origin))throw new ProductClientError('STALE_VIEW');if(!a || normalAccessReason(d,r.body.decision) || (!r.retry&&!same(a,r.request)) || r.retry&&(a.decision?a.decision!==r.body.decision:!same(a,r.request)))throw new ProductClientError('STALE_VIEW');}
      else {const v=await this.product.permissions(r.origin.workspaceId);if(!this.bound(r.origin)||!viewValid(v,r.origin.workspaceId,r.origin.rootBinding)||!r.retry&&r.source!==JSON.stringify([v.peRevision,v.rootBinding,v.profiles]))throw new ProductClientError('STALE_VIEW');}
      if(!this.bound(r.origin)||this.commonReason())throw new ProductClientError('STALE_VIEW');posted=true;
      const receipt=r.kind==='grant'?await this.product.grant(r.body):r.kind==='revoke'?await this.product.revoke(r.body):await this.product.accessDecision(r.body);
      if(r.kind==='access' ? !('requestId'in receipt)||receipt.requestId!==r.body.requestId||!('decision'in receipt)||receipt.decision!==r.body.decision||!('acknowledged'in receipt)||receipt.acknowledged!==true : !('workspaceId'in receipt)||receipt.workspaceId!==r.origin.workspaceId||!('grantId'in receipt)||receipt.grantId!==r.body.grantId)throw new ProductClientError('SOURCE_UNAVAILABLE');
      this.update({action:{phase:'confirmed',descriptor:r,bindingValid:this.bound(r.origin)},message:this.bound(r.origin)?'Decision receipt returned. Refreshing canonical permissions/task state.':'Receipt returned for an earlier Project/task. Inspect the original canonical state.'});
    }catch(error){const failure=productFailure(error),refused=!posted||['STALE_VIEW','INVALID_REQUEST','AUTHORITY_DENIED','PROFILE_UNAVAILABLE','LIFECYCLE_UNAVAILABLE','NOT_FOUND'].includes(failure.code);this.update({action:{phase:refused?'refused':'uncertain',descriptor:r,bindingValid:this.bound(r.origin)},message:refused?`${failure.message} Read and review again; no automatic retry.`:'Decision outcome unconfirmed. Read canonical state; do not submit a new action blindly.'});}
    if(this.bound(r.origin))await this.refreshOutcome();
  }
  private reconcile(){const a=this.state.action,r=a.descriptor;if(a.phase!=='uncertain'||!r||!this.sameOrigin(r.origin))return;
    if(r.kind==='access'){const p=pendingAccess(this.navigation.getSnapshot().detail.value);if(p?.requestId===r.body.requestId&&p.decision===r.body.decision&&p.acknowledged&&!p.acknowledgementPending&&!p.completionPending)this.update({action:{...a,phase:'confirmed'},message:'Recorded ACCESS decision and durable completion verified. No task resumed.'});}
    else {const v=this.freshView(),g=v?.grants.items.find(g=>g.id===r.body.grantId);if(g&&(r.kind==='revoke'?g.revokedAt!==null:same(shape(g),shape(r.body))))this.update({action:{...a,phase:'confirmed'},message:r.kind==='revoke'?'Revocation verified in canonical permissions.':g.revokedAt===null?'Grant verified in canonical permissions.':'Grant recorded; it is now revoked. Authority remains revoked.'});}
  }
  async refreshOutcome(){const r=this.state.action.descriptor;if(r&&!this.sameOrigin(r.origin)){this.update({message:'Return to the original Project/task to inspect the action. Old session/context reviews cannot be confirmed.'});return;}
    await this.load();const executionId=this.origin()?.executionId;if(executionId)await this.navigation.selectExecution(executionId);await this.navigation.loadWorkspaces();this.reconcile();
  }
  async reviewSameAction(){const a=this.state.action,r=a.descriptor,reviewVersion=this.reviewVersion;if(a.phase!=='uncertain'||!r||!this.sameOrigin(r.origin)||this.commonReason())return;await this.refreshOutcome();if(reviewVersion!==this.reviewVersion||this.state.action.phase!=='uncertain'||!this.sameOrigin(r.origin)||!this.freshView())return;
    if(r.kind==='access'){const p=pendingAccess(this.navigation.getSnapshot().detail.value);if(p?.decision===r.body.decision){await this.reviewAccess(p.decision);return;}if(!same(p,r.request)||this.accessReason(r.body.decision)){this.update({message:'Original ACCESS preview changed. Inspect canonical state; the old action cannot be freshly accepted.'});return;}}
    this.update({review:{...structuredClone(r),origin:this.origin()!,retry:true},message:'Review the original frozen same-action body. This is an explicit retry, not a new grant or automatic approval.'});
  }
  /** Recovery inspection itself is consequential; only an explicit consent button calls this method. */
  recoveryReason = () => {
    const n=this.navigation.getSnapshot();
    return this.recoveryBusy?'Recovery request pending.':this.state.action.phase==='pending'||this.state.action.phase==='uncertain'?'Inspect the permission/ACCESS outcome first.':n.connection.status!=='online'?'Reconnect before reviewing recovery.':!selectedWorkspace(n)||n.workspaces.stale||n.workspaces.loading?'Refresh the selected Project.':null;
  };
  setRecoveryTarget = (jobId:string|null) => {if(jobId!==this.recoveryTarget){this.recoveryTarget=jobId;if(this.state.recovery.review?.ticket.kind==='check-job')this.cancelRecovery();this.recoveryVersion++;}};
  private recoverySource(input:RecoveryCheck):string|null {
    const n=this.navigation.getSnapshot(),d=n.detail.value;
    if(input.kind==='workspace'&&!n.selection.executionId){const h=n.selection.threadId?n.histories[n.selection.threadId]:null;const row=h?.items.find(r=>r.turnId===input.targetId);return h&&!h.stale&&!h.loading&&row?JSON.stringify(row):null;}
    if(!d||n.detail.stale||n.detail.loading||n.detail.error||d.executionId!==n.selection.executionId||d.threadId!==n.selection.threadId)return null;
    if(input.kind==='caller'&&input.targetId!==d.executionId || input.kind==='workspace'&&input.targetId!==d.turnId)return null;
    return JSON.stringify(d);
  }
  private async readRecoverySource(r:RecoveryReviewBinding):Promise<boolean> {
    if(r.origin.executionId){const d=await this.product.execution(r.origin.executionId);if(JSON.stringify(d)!==r.source)return false;}
    else {const n=this.navigation.getSnapshot();if(!n.selection.threadId)return false;await this.navigation.loadHistory();if(this.recoverySource(r.input)!==r.source)return false;}
    if(r.check){const c=await this.product.checkDetail(r.check.executionId,r.check.jobId);if(!same(c,r.check))return false;}
    return true;
  }
  private observeRecovery(){
    const r=this.state.recovery.review;
    if(r&&(!this.bound(r.origin)||this.navigation.getSnapshot().connection.status!=='online'||!this.navigation.getSnapshot().detail.loading&&this.recoverySource(r.input)!==r.source)){
      this.cancelRecovery();this.recoveryUpdate({message:'Recovery review is stale after a context or source change. Start a new explicit review.'});
    }
  }
  private recoveryUpdate(p:Partial<RecoveryState>){this.update({recovery:{...this.state.recovery,...p}});}
  cancelRecovery = () => {
    this.recoveryVersion++;if(this.recoveryTimer)clearTimeout(this.recoveryTimer);this.recoveryTimer=null;
    this.recoveryUpdate({review:null,...(this.state.recovery.unresolved&&!this.recoveryBusy?{phase:'uncertain' as const,message:'Outcome not confirmed. Read canonical state or start a new explicit recovery review.'}:{})});
  };
  private showRecovery(r:RecoveryReviewBinding){
    this.cancelReview();this.cancelRecovery();this.recoveryUpdate({review:r,message:null});
    this.recoveryTimer=setTimeout(()=>{if(this.state.recovery.review===r){this.cancelRecovery();this.recoveryUpdate({message:'Recovery review expired. Start a new explicit review. No new confirmation was sent; an earlier unconfirmed outcome remains unresolved.'});}},Math.max(0,r.ticket.expiresAt-this.now()));
    this.recoveryTimer.unref?.();
  }
  async reviewRecovery(input:RecoveryCheck,check?:CheckDetail){
    this.attach();if(input.consent!==true||this.recoveryReason())return;
    const origin=this.origin(),source=this.recoverySource(input);if(!origin||!source)return;
    const previous=this.state.recovery.attempt;
    if(this.state.recovery.unresolved&&previous&&(!this.sameOrigin(previous.review.origin)||previous.review.input.kind!==input.kind||previous.review.input.targetId!==input.targetId)){this.recoveryUpdate({message:'Outcome not confirmed. Return to the original incident to inspect or review it before another recovery action.'});return;}
    if(input.kind==='check-job'&&(!check||check.jobId!==input.targetId||check.executionId!==origin.executionId||check.turnId!==this.navigation.getSnapshot().detail.value?.turnId))return;
    if(input.kind==='check-job')this.recoveryTarget=input.targetId;
    this.cancelReview();this.cancelRecovery();const version=this.recoveryVersion;
    const frozen=structuredClone(input),retained=check?structuredClone(check):null;
    this.recoveryBusy=true;this.recoveryUpdate({phase:'checking',receipt:null,message:'Recovery inspection pending with your consent. No recovery action confirmed.'});
    try {
      const ticket=await this.product.recoveryCheck(frozen);
      if(version!==this.recoveryVersion||!this.bound(origin))return;
      if(!validRecoveryTicket(ticket,frozen,this.now()))throw new ProductClientError('SOURCE_UNAVAILABLE');
      const binding:RecoveryReviewBinding={input:frozen,ticket:structuredClone(ticket),origin,source,check:retained,retry:false};
      if(!await this.readRecoverySource(binding)||version!==this.recoveryVersion||!this.bound(origin))throw new ProductClientError('STALE_VIEW');
      this.recoveryUpdate({phase:'review'});this.showRecovery(binding);
    }catch(error){if(version===this.recoveryVersion&&this.bound(origin)){const e=productFailure(error);this.recoveryUpdate({phase:'unavailable',review:null,message:`${e.message} Recovery eligibility was not established. Start a new explicit review when ready.`});}}
    finally{this.recoveryBusy=false;this.recoveryUpdate(this.state.recovery.phase==='checking'?{phase:this.state.recovery.unresolved?'uncertain':'idle'}:{});}
  }
  recoveryConfirmReason(action:string){
    const r=this.state.recovery.review;
    if(!r)return 'No current server recovery review.';
    if(this.recoveryReason())return this.recoveryReason();
    if(!this.bound(r.origin)||this.recoverySource(r.input)!==r.source)return 'Recovery source or context changed. Review again.';
    if(r.ticket.expiresAt<=this.now())return 'Recovery review expired. Start a new explicit review.';
    if(r.check&&this.recoveryTarget!==r.check.jobId)return 'Selected CHECK changed. Review again.';
    if(!r.ticket.actions.includes(action))return 'This action was not offered by the backend.';
    if(r.retry&&this.state.recovery.attempt?.body.action!==action)return 'Only the original same action may be retried.';
    return null;
  }
  async confirmRecovery(action:string){
    const r=this.state.recovery.review;if(!r||this.recoveryConfirmReason(action))return;
    const previous=this.state.recovery.attempt;
    // A new server review may rebind an expired ticket; the same action retains its attempt identity.
    const id=previous&&previous.review.origin.key===r.origin.key&&previous.review.input.kind===r.input.kind&&previous.review.input.targetId===r.input.targetId&&previous.body.action===action?previous.body.idempotencyId:this.recoveryId();
    const body:RecoveryConfirm=r.retry?structuredClone(previous!.body):{reviewId:r.ticket.reviewId,action,idempotencyId:id,consent:true};
    const attempt:RecoveryAttempt={review:structuredClone(r),body};this.cancelRecovery();const version=this.recoveryVersion;
    this.recoveryBusy=true;this.recoveryUpdate({phase:'confirming',attempt,receipt:null,message:'Recovery confirmation pending. Outcome not confirmed.'});let posted=false;
    try {
      if(!await this.readRecoverySource(r)||version!==this.recoveryVersion||!this.bound(r.origin)||r.ticket.expiresAt<=this.now()||this.navigation.getSnapshot().connection.status!=='online')throw new ProductClientError('STALE_VIEW');
      posted=true;const receipt=await this.product.recoveryConfirm(body);
      if(receipt.kind!==r.input.kind||receipt.targetId!==r.input.targetId||receipt.action!==action||!['applied','pending'].includes(receipt.state)||typeof receipt.effectiveState!=='string'||typeof receipt.duplicate!=='boolean')throw new ProductClientError('SOURCE_UNAVAILABLE');
      this.recoveryUpdate({unresolved:receipt.state!=='applied',phase:receipt.state==='applied'?'confirmed':'uncertain',receipt:structuredClone(receipt),message:`${this.bound(r.origin)?'':'Earlier Project/task: '}Server receipt · ${receipt.state} · ${receipt.effectiveState}. ${receipt.state==='pending'?'Recovery remains pending; inspect and explicitly review again.':'No task resumed. Any remaining caller settlement requires a separate review; Continue remains explicit.'}`});
    }catch(error){const e=productFailure(error);const refused=!posted||['STALE_VIEW','INVALID_REQUEST','AUTHORITY_DENIED','OWNER_REVIEW_REQUIRED'].includes(e.code);this.recoveryUpdate({unresolved:this.state.recovery.unresolved||!refused,phase:refused&&!this.state.recovery.unresolved?'unavailable':'uncertain',message:refused?`${e.message} Start a new explicit recovery review.`:'Outcome not confirmed. Read canonical state before considering the same action. No automatic retry.'});}
    finally{this.recoveryBusy=false;this.recoveryUpdate({});}
    if(this.bound(r.origin))await this.refreshRecovery();
  }
  async refreshRecovery(){
    const a=this.state.recovery.attempt;if(!a||!this.sameOrigin(a.review.origin)||this.navigation.getSnapshot().connection.status!=='online')return;
    const o=this.origin()!;
    if(o.executionId)await this.navigation.selectExecution(o.executionId);else await this.navigation.loadHistory();
    if(!this.bound(o))return;await this.navigation.loadWorkspaces();if(!this.bound(o))return;await this.load();
    if(!this.bound(o))return;
    if(a.review.check){try{const c=await this.product.checkDetail(a.review.check.executionId,a.review.check.jobId);if(this.bound(o))this.recoveryUpdate({observation:c});}catch(error){if(this.bound(o))this.recoveryUpdate({message:`${this.state.recovery.message??''} CHECK reread unavailable: ${productFailure(error).message}`});}}
    // P3/P9 expose effective state, not this confirmation's idempotency receipt. Never infer a matching receipt.
  }
  async reviewRecoverySameAction(){
    const a=this.state.recovery.attempt;if(!a||!this.state.recovery.unresolved||this.recoveryReason())return;
    const r=a.review,version=this.recoveryVersion;
    if(!this.bound(r.origin)||r.ticket.expiresAt<=this.now()){this.recoveryUpdate({message:'The original review expired or its session/context changed. Start a new explicit server review.'});return;}
    try {
    await this.refreshRecovery();
    if(version!==this.recoveryVersion||!this.bound(r.origin))return;
    if(this.recoverySource(r.input)!==r.source||!await this.readRecoverySource(r)){this.recoveryUpdate({message:'Canonical recovery state changed. Start a new explicit server review for the current state.'});return;}
    if(version===this.recoveryVersion&&this.bound(r.origin)&&r.ticket.expiresAt>this.now())this.showRecovery({...structuredClone(r),retry:true});
    }catch(error){if(version===this.recoveryVersion&&this.bound(r.origin))this.recoveryUpdate({message:`Outcome not confirmed. Source reread unavailable: ${productFailure(error).message}`});}
  }

}
