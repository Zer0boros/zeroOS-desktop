import type {NavigationState} from './presentation';
import type {AdmissionReadiness} from '../api/connection';
export type ConnectionStage='idle'|'health'|'session'|'lifecycle'|'workspaces'|'complete';
export type VerifiedStage='none'|'api'|'session'|'authenticated';
export interface ConnectionProgress {stage:ConnectionStage;verified:VerifiedStage}
export interface ConnectionTrace extends ConnectionProgress {attempt:number;startedAt:number;finishedAt:number|null}
export const lifecycleNames=['off','starting','ready','active','stopping','startup_failed','recovery','unknown'] as const;
export const diagnosticCodes=['NONE','OFFLINE','UNKNOWN_SERVICE','CONNECTION_ERROR','INVALID_REQUEST','AUTHORITY_DENIED','NOT_FOUND','NOT_ACTIVATED','STALE_VIEW','SOURCE_UNAVAILABLE','WORKSPACE_BLOCKED','LIFECYCLE_UNAVAILABLE','CAPACITY','PROFILE_UNAVAILABLE','OWNER_REVIEW_REQUIRED'] as const;
export interface ConnectionProjection {
  version:1;attempt:number;status:NavigationState['connection']['status'];stage:ConnectionStage;
  backend:'unknown'|'available'|'unavailable'|'stale';session:'unknown'|'pending'|'verified'|'failed'|'stale';
  lifecycle:typeof lifecycleNames[number];model:'unknown'|'unavailable'|'observed'|'stale';
  product:'unknown'|'available'|'not_activated'|'unavailable'|'stale';
  code:typeof diagnosticCodes[number];httpStatus:number|null;elapsedSeconds:number;
}
export function elapsedSeconds(trace:ConnectionTrace|undefined,now:number):number {
  return trace?Math.min(31536000,Math.max(0,Math.floor(((trace.finishedAt??now)-trace.startedAt)/1000))):0;
}
/** Construct a closed value, never spread status/error/readiness objects into diagnostics. */
export function connectionProjection(state:NavigationState,readiness:AdmissionReadiness|null,now=performance.now(),modelLoading=false):ConnectionProjection {
  const c=state.connection,trace=c.diagnostics,online=c.status==='online',error=c.error??state.workspaces.error;
  const lifecycle=online&&lifecycleNames.includes(c.observation?.lifecycle as ConnectionProjection['lifecycle'])?c.observation!.lifecycle as ConnectionProjection['lifecycle']:'unknown';
  return {version:1,attempt:trace?.attempt??0,status:c.status,stage:trace?.stage??'idle',
    backend:online?'available':c.status==='loading'&&trace?.verified!==undefined&&trace.verified!=='none'?'available':c.status==='loading'?'unknown':c.error?.code==='UNKNOWN_SERVICE'?'unknown':trace?.verified&&trace.verified!=='none'?'stale':c.status==='offline'?'unavailable':'unknown',
    session:online?'verified':c.status==='loading'?'pending':c.error?.code==='AUTHORITY_DENIED'?'failed':c.observation?'stale':'unknown',
    lifecycle,model:(!online||modelLoading)&&readiness?.observation?'stale':!online?'unknown':!readiness?.observation?'unknown':(readiness.observation.loaded||readiness.observation.codingLoaded)?'observed':'unavailable',
    product:state.workspaces.stale&&state.workspaces.loaded?'stale':state.workspaces.error?.code==='NOT_ACTIVATED'?'not_activated':state.workspaces.error?'unavailable':state.workspaces.loaded?'available':'unknown',
    code:error&&diagnosticCodes.includes(error.code)?error.code:'NONE',httpStatus:error?.httpStatus??null,elapsedSeconds:elapsedSeconds(trace,now)};
}
export const diagnosticClockPending=(connection:NavigationState['connection'])=>connection.diagnostics?.finishedAt===null;
export const diagnosticExplanation=(code:ConnectionProjection['code'])=>({
  NONE:'No verified connection error.',OFFLINE:'The connection read could not reach the API. This does not prove its process stopped.',
  UNKNOWN_SERVICE:'The endpoint did not identify zeroOS. No session bootstrap was attempted.',CONNECTION_ERROR:'The connection read was interrupted or could not be verified. Reconnect can retry.',
  AUTHORITY_DENIED:'The session ended or needs reconnecting. Choose Reconnect in Local services (⋯).',NOT_ACTIVATED:'Project support is not activated; this is separate from backend connection.',
}[code as 'NONE'|'OFFLINE'|'UNKNOWN_SERVICE'|'CONNECTION_ERROR'|'AUTHORITY_DENIED'|'NOT_ACTIVATED']??'The requested read was refused or could not be verified. Refresh its view.');
export interface NativeStartupStatus {version:2;operation:'idle'|'reconnect';phase:'idle'|'checking'|'api_available'|'connected'|'uncertain';pending:boolean;elapsedSeconds:number;code:'NONE'|'UNKNOWN_SERVICE';frontend:'ready'|'unknown'|'unavailable'|'incompatible';stages?:Array<{phase:NativeStartupStatus['phase'];elapsedSeconds:number}>}
export function parseNativeStartup(value:unknown):NativeStartupStatus|null {
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  if(!['code,elapsedSeconds,frontend,operation,pending,phase,version','code,elapsedSeconds,frontend,operation,pending,phase,stages,version'].includes(Object.keys(v).sort().join(','))||v.version!==2||!['idle','reconnect'].includes(String(v.operation))||typeof v.pending!=='boolean'||!Number.isSafeInteger(v.elapsedSeconds)||Number(v.elapsedSeconds)<0||Number(v.elapsedSeconds)>31536000||
    !['idle','checking','api_available','connected','uncertain'].includes(String(v.phase))||!['NONE','UNKNOWN_SERVICE'].includes(String(v.code))||!['ready','unknown','unavailable','incompatible'].includes(String(v.frontend)))return null;
  let stages:NativeStartupStatus['stages'];
  if(v.stages!==undefined){
    if(!Array.isArray(v.stages)||v.stages.length>8)return null;
    stages=[];let previous=0;
    for(const item of v.stages){if(!item||typeof item!=='object'||Array.isArray(item))return null;const r=item as Record<string,unknown>;
      if(Object.keys(r).sort().join(',')!=='elapsedSeconds,phase'||typeof r.phase!=='string'||!['checking','api_available','connected','uncertain'].includes(String(r.phase))||!Number.isSafeInteger(r.elapsedSeconds)||Number(r.elapsedSeconds)<previous||Number(r.elapsedSeconds)>31536000)return null;
      previous=Number(r.elapsedSeconds);stages.push({phase:r.phase as NativeStartupStatus['phase'],elapsedSeconds:previous});
    }
  }
  return {version:2,stages,operation:v.operation as NativeStartupStatus['operation'],phase:v.phase as NativeStartupStatus['phase'],pending:v.pending,elapsedSeconds:Number(v.elapsedSeconds),code:v.code as NativeStartupStatus['code'],frontend:v.frontend as NativeStartupStatus['frontend']};
}
export function connectionSummary(p:ConnectionProjection,native:NativeStartupStatus|null):string {const s=connectionOverview(p,native);return s.progress??s.title;}
export function sanitizedDiagnostics(p:ConnectionProjection,native:NativeStartupStatus|null):string {
  // Re-project every field through fixed value sets; arbitrary callers cannot leak text to clipboard.
  const member=(value:unknown,values:readonly string[])=>typeof value==='string'&&values.includes(value)?value:'unknown';
  const n=parseNativeStartup(native);
  return ['ZER0 sanitized connection diagnostics','Backend endpoint: http://127.0.0.1:8787',
    `Last verified API: ${member(p.backend,['unknown','available','unavailable','stale'])}`,`Session: ${member(p.session,['unknown','pending','verified','failed','stale'])}`,
    `Supervisor lifecycle: ${member(p.lifecycle,lifecycleNames)}`,`Model residency: ${member(p.model,['unknown','unavailable','observed','stale'])}; Coding qualification pending`,
    `Product read: ${member(p.product,['unknown','available','not_activated','unavailable','stale'])}`,`Connection stage: ${member(p.stage,['idle','health','session','lifecycle','workspaces','complete'])}`,
    `Connection elapsed/terminal duration: ${Number.isSafeInteger(p.elapsedSeconds)&&p.elapsedSeconds>=0&&p.elapsedSeconds<=31536000?p.elapsedSeconds:0}s`,
    `Error code: ${member(p.code,diagnosticCodes)}`,`HTTP status: ${Number.isInteger(p.httpStatus)&&Number(p.httpStatus)>=100&&Number(p.httpStatus)<=599?p.httpStatus:'Unknown'}`,
    ...(n?[`Frontend document: ${n.frontend}`,`Native operation: ${n.phase} · ${n.elapsedSeconds}s · ${n.code}`,`Observed native stages: ${(n.stages??[]).map(s=>`${s.phase} at ${s.elapsedSeconds}s`).join(' → ')||'Unknown'}`]:['Native operation: Unknown'])].join('\n');
}
export async function copySanitizedDiagnostics(write:((text:string)=>Promise<void>)|undefined,p:ConnectionProjection,native:NativeStartupStatus|null):Promise<boolean> {
  if(!write)return false;
  try {await write(sanitizedDiagnostics(p,native));return true;}catch{return false;}
}

export const nativeStageLabel=(phase:NativeStartupStatus['phase'])=>({idle:'No native read',checking:'Checking local services',api_available:'Backend API verified',connected:'Authenticated connection verified',uncertain:'Connection unverified'}[phase]);
export function operationalTitle(lifecycle:string):string {
  if(lifecycle==='ready')return 'Connected to zeroOS';
  if(lifecycle==='active')return 'zeroOS working';
  if(lifecycle==='recovery')return 'zeroOS recovery required';
  if(lifecycle==='stopping')return 'zeroOS stopping…';
  if(lifecycle==='off')return 'Waiting for zeroOS to start';
  if(lifecycle==='starting')return 'zeroOS starting…';
  return 'zeroOS unavailable for normal Coding operations';
}
export function connectionOverview(p:ConnectionProjection,native:NativeStartupStatus|null):{title:string;detail:string;progress:string|null;completion:string|null;error:string|null} {
  if(native?.frontend==='incompatible')return {title:'Incompatible zeroOS interface version',detail:'Use the matching zeroOS release. Your loaded draft is retained.',progress:null,completion:null,error:null};
  if(p.status==='online')return {title:operationalTitle(p.lifecycle),detail:`Supervisor ${p.lifecycle.toUpperCase()} · Backend API available`,progress:null,completion:null,error:null};
  if(p.status==='loading')return {title:'Connecting to zeroOS',detail:p.backend==='available'?'Backend API available · authentication pending':'Backend API not yet verified',progress:`${({health:'Checking backend API',session:'Authenticating local session',lifecycle:'Verifying Supervisor state',workspaces:'Reading Projects',idle:'Verifying connection',complete:'Verifying connection'})[p.stage]} · ${p.elapsedSeconds}s elapsed`,completion:null,error:null};
  if(p.status==='offline')return {title:p.code==='UNKNOWN_SERVICE'?'Backend endpoint is not zeroOS':p.backend==='unavailable'?'Waiting for zeroOS backend':'Connection unverified',detail:'Supervisor state is unknown or stale.',progress:null,completion:null,error:diagnosticExplanation(p.code)};
  return {title:'Waiting for zeroOS',detail:'Start zeroOS from its own interface. ZER0 will connect automatically when ready.',progress:native?.pending?`${nativeStageLabel(native.phase)} · ${native.elapsedSeconds}s elapsed`:null,completion:null,error:null};
}
export function connectionHeadline(p:ConnectionProjection,native:NativeStartupStatus|null):string {const value=connectionOverview(p,native);return value.progress??value.title;}
