import {HOST_BAD_RESPONSE_ENDPOINT,type BadResponseView} from '../../../shared/contracts/promptFilterFeedback';
import {HOST_USERS_ACCESS_ENDPOINT,type HostUsersAccessAction,type HostUsersAccessOutcome,type HostUsersAccessView} from '../../../shared/contracts/hostUsersAccess';
import type {ManagementContext,ManagedDirectory,ManagedOutcome,PersonalUsersAccessApi} from '../../../shared/contracts/personalManagement';
/** Owner t519u: Users & Access on this Mac reuses the shared management board over the admin-only host endpoint.
 *  Success is only ever the server's confirmed outcome; anything else is reported as "Not done". */
export const HOST_MANAGEMENT_CONTEXT:ManagementContext=Object.freeze({version:1,grantRevision:1,actions:['users.list','users.invite','users.cancel','users.approve','users.decline','users.block','users.revoke-sessions']}) as ManagementContext;
export class HostUsersAccessError extends Error{}

// Host errors: the board is the Local Admin's Users & Access page. Show only reviewed server copy;
// map the server's earlier "this Mac" refusals; anything else becomes one approved admin line.
const HOST_NOT_DONE_TEXT='Users & Access could not be loaded. Refresh and try again.';
// Design Reviewer action-step wording (v4). Edit only here; old text stays an allowlist input.
const HOST_DR_ACTION_COPY=Object.freeze({
 notAllowedHere:"This action isn't allowed here. Open zeroOS as Admin on this computer.",
 deletionPending:'Access ended and data deletion is pending. Wait for deletion to finish before trying again.',
 requestExpired:'This request has expired. Start a new request and try again.',
 requestInvalid:"This request isn't valid. Refresh and try again.",
});
// Allowlist: only known reviewed server messages are shown, always as the approved copy below.
// A known message wrapped in a short prefix or suffix (a code, "Error:", punctuation, spaces) still
// shows only the approved copy. Anything else becomes the approved Admin fallback line.
const HOST_APPROVED_COPY:ReadonlyArray<readonly [string,string]>=Object.freeze([
 ['No identity session. The local launcher session is not an identity.','Sign in to zeroOS as Admin on this computer, then try again.'],
 ['Sign in to zeroOS as Admin on this computer, then try again.','Sign in to zeroOS as Admin on this computer, then try again.'],
 ['This needs the Admin sign-in on this computer. You are signed in with a personal session, which cannot open it. Open zeroOS from its controller on this computer. Nothing changed.','Your personal sign-in cannot open Users & Access. Open zeroOS as Admin on this computer.'],
 ['Your personal sign-in cannot open Users & Access. Open zeroOS as Admin on this computer.','Your personal sign-in cannot open Users & Access. Open zeroOS as Admin on this computer.'],
 ['This account has reached its limit of 16 stored passkeys. No invite was created. In Users & Access, revoke a sign-in you no longer use and select Add sign-in again.','The account has 16 stored passkeys. Use an existing passkey. No invite was created.'],
 ['The account has 16 stored passkeys. Use an existing passkey. No invite was created.','The account has 16 stored passkeys. Use an existing passkey. No invite was created.'],
 ['The Local Admin context on this Mac is required.','Admin access on this computer is required. Open zeroOS on this computer.'],
 ['The Local Admin context on this computer is required. Open zeroOS from its controller on this computer.','Admin access on this computer is required. Open zeroOS on this computer.'],
 ['Admin access on this computer is required. Open zeroOS on this computer.','Admin access on this computer is required. Open zeroOS on this computer.'],
 ['Not done. Nothing changed. Refresh and try again; zeroOS on this Mac may ask you to unlock once.','Not done. Nothing changed. Refresh and try again; zeroOS on this computer may ask you to unlock once.'],
 ['Not done. Nothing changed. Refresh and try again; zeroOS on this computer may ask you to unlock once.','Not done. Nothing changed. Refresh and try again; zeroOS on this computer may ask you to unlock once.'],
 ['Not confirmed on this Mac. Nothing changed.','Not confirmed on this computer. Nothing changed.'],
 ['Not confirmed on this computer. Nothing changed.','Not confirmed on this computer. Nothing changed.'],
 ['Confirmation declined on this Mac.','Confirmation declined on this computer.'],
 ['Confirmation declined on this computer.','Confirmation declined on this computer.'],
 ['The prompt filter change was not confirmed. Refresh Users & Access.','The prompt filter change was not confirmed. Refresh Users & Access.'],
 ['Passkey recovery history is full. This account cannot add another passkey. Use an existing approved passkey if available. No invite was created.','Passkey recovery history is full. This account cannot add another passkey. Use an existing approved passkey if available. No invite was created.'],
 ['A replacement is already in progress. Finish or cancel that request before trying again.','A replacement is already in progress. Finish or cancel that request before trying again.'],
 ['A passkey is already being created for this account. Finish that attempt or try Add sign-in again in two minutes. No invite was created.','A passkey is already being created for this account. Finish that attempt or try Add sign-in again in two minutes. No invite was created.'],
 ['Account access has ended. Permanent data deletion is pending. Restart zeroOS to retry cleanup; do not restore an older build.','Account access has ended. Permanent data deletion is pending. Restart zeroOS to retry cleanup; do not restore an older build.'],
 ['Phone invitations are not configured on this computer.','Phone invitations are not configured on this computer.'],
 ['This request is not valid.',HOST_DR_ACTION_COPY.requestInvalid],
 ['This action is not available for your account.','This action is not available for your account.'],
 ['The request changed. Refresh before continuing.','The request changed. Refresh before continuing.'],
 ['This request has expired.',HOST_DR_ACTION_COPY.requestExpired],
 ['The server is busy. Try again later.','The server is busy. Try again later.'],
 ["This sign-in can't approve requests. Contact your Admin.","This sign-in can't approve requests. Contact your Admin."],
 ['The result could not be confirmed. Check its status before trying again.','The result could not be confirmed. Check its status before trying again.'],
 ['Bad response reports are unavailable.','Bad response reports are unavailable.'],
 // Board refusal wording used by the client board tests for a 403 ZEROOS-IDENTITY-003, and the short deletion-pending wording.
 ['Not allowed here.',HOST_DR_ACTION_COPY.notAllowedHere],
 ['Access ended. Data deletion is pending.',HOST_DR_ACTION_COPY.deletionPending],
 ['Not done. Nothing changed. Refresh and try again.','Not done. Nothing changed. Refresh and try again.'],
 ['Deletion could not be confirmed. Refresh Users & Access before trying again.','Deletion could not be confirmed. Refresh Users & Access before trying again.'],
 ['Not done. Removing one device is not switched on on this Mac yet, so nothing changed. To sign it out now, block them or use Sign out everywhere.','Not done. Removing one sign-in is not switched on on this computer yet, so nothing changed. To sign it out now, block them or use Sign out everywhere.'],
 ['Add their name first.','Add their name first.'],
 ['Could not verify a shareable invite for this person. Check Open invites before creating another.','Could not verify a shareable invite for this person. Check Open invites before creating another.'],
 ['Could not verify removal. Refresh the device list and check it before trying again.','Could not verify removal. Refresh the sign-in list and check it before trying again.'],
 ['Review an existing user before deleting.','Review an existing user before deleting.'],
 ['Not done. Unexpected answer from zeroOS.','Not done. Unexpected answer from zeroOS.'],
 ['Not done. The change was not confirmed.','Not done. The change was not confirmed.'],
 ['Not done. zeroOS could not be reached.','Not done. zeroOS could not be reached.'],
 // v4 M1: every approved output is also an identity row, so a second pass (the board's notDone) is a no-op.
 ['Only the Admin can approve this. Sign in as the Admin on this computer.','Only the Admin can approve this. Sign in as the Admin on this computer.'],
 ['Not done. Removing one sign-in is not switched on on this computer yet, so nothing changed. To sign it out now, block them or use Sign out everywhere.','Not done. Removing one sign-in is not switched on on this computer yet, so nothing changed. To sign it out now, block them or use Sign out everywhere.'],
 ['Could not verify removal. Refresh the sign-in list and check it before trying again.','Could not verify removal. Refresh the sign-in list and check it before trying again.'],
 [HOST_DR_ACTION_COPY.notAllowedHere,HOST_DR_ACTION_COPY.notAllowedHere],
 [HOST_DR_ACTION_COPY.deletionPending,HOST_DR_ACTION_COPY.deletionPending],
 [HOST_DR_ACTION_COPY.requestExpired,HOST_DR_ACTION_COPY.requestExpired],
 [HOST_DR_ACTION_COPY.requestInvalid,HOST_DR_ACTION_COPY.requestInvalid],
 [HOST_NOT_DONE_TEXT,HOST_NOT_DONE_TEXT],
] as ReadonlyArray<readonly [string,string]>);
// The approval refusal: the viewer of this board is the Admin on this computer, so it says what happened and what to do.
export const HOST_NOT_DONE=HOST_NOT_DONE_TEXT;
const HOST_APPROVE_REFUSAL=/^Only the (?:Mac admin|Admin) can approve\b[^.]*\.(?:\s*Nothing changed\.)?$/i;
const HOST_APPROVE_COPY='Only the Admin can approve this. Sign in as the Admin on this computer.';
// Prefix/suffix around a known core: short, no path, no markup, no line breaks.
const HOST_AFFIX=/^[^\n\r\u2028\u2029<>{}\/\\~]{0,40}$/;
const HOST_MAC=/\bmac(?:os)?\b/i;

export function hostDisplayMessage(raw:string):string{
 const message:unknown=raw;
 if(typeof message!=='string'||!message.trim()||message.length>400)return HOST_NOT_DONE_TEXT;
 if(/[\n\r\u2028\u2029]/.test(message))return HOST_NOT_DONE_TEXT;
 const text=message.trim();
 let shown:string|undefined;
 for(const [core,copy] of HOST_APPROVED_COPY){
  const i=text.indexOf(core);if(i<0)continue;
  if(HOST_AFFIX.test(text.slice(0,i))&&HOST_AFFIX.test(text.slice(i+core.length))){shown=copy;break;}
 }
 if(!shown&&HOST_APPROVE_REFUSAL.test(text))shown=HOST_APPROVE_COPY;
 if(!shown||HOST_MAC.test(shown))return HOST_NOT_DONE_TEXT;
 return shown;
}

export function createHostUsersAccessApi(base:string,request:typeof fetch=(...args)=>fetch(...args)){
 async function call(body?:HostUsersAccessAction|Record<string,unknown>,signal?:AbortSignal,path=HOST_USERS_ACCESS_ENDPOINT){
  const response=await request(base+path,{credentials:'include',cache:'no-store',signal,...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  let envelope:{ok?:boolean;data?:unknown;error?:{message?:string}}|null=null;try{envelope=await response.json();}catch{/* below */}
  if(!response.ok||envelope?.ok!==true||!envelope.data||typeof envelope.data!=='object')throw new HostUsersAccessError(hostDisplayMessage(envelope?.error?.message??'Not done. zeroOS could not be reached.'));
  return envelope.data;
 }
 async function view(signal?:AbortSignal){const v=await call(undefined,signal) as HostUsersAccessView;if(v.version!==1||!Array.isArray(v.people)||!v.owner||!Number.isSafeInteger(v.revision))throw new HostUsersAccessError('Not done. Unexpected answer from zeroOS.');return v;}
 async function act(body:HostUsersAccessAction|Record<string,unknown>,signal?:AbortSignal){const v=await call(body,signal) as HostUsersAccessOutcome;if(v.status!=='confirmed')throw new HostUsersAccessError('Not done. The change was not confirmed.');return v;}
 async function badResponses(signal?:AbortSignal):Promise<BadResponseView[]>{
  const value=await call(undefined,signal,HOST_BAD_RESPONSE_ENDPOINT) as {version?:unknown;reports?:unknown};
  if(value.version!==1||!Array.isArray(value.reports)||value.reports.length>256||value.reports.some(r=>!r||
    typeof r.reportId!=='string'||(r.kind!=='reply'&&r.kind!=='image')||typeof r.reporter!=='string'||typeof r.at!=='string'))
   throw new HostUsersAccessError('Bad response reports are unavailable.');
  return value.reports.map(({reportId,kind,reporter,at})=>({reportId,kind,reporter,at}));
 }
 return {view,act,badResponses};
}
/** Adapts the host endpoint to the shared board; `onView` lets the page show Super devices from the same read. */
export function hostBoardApi(host:ReturnType<typeof createHostUsersAccessApi>,onView:(v:HostUsersAccessView)=>void=()=>{}):PersonalUsersAccessApi{
 return {
  async load(){const v=await host.view();onView(v);return {version:1,grantRevision:1,revision:v.revision,people:v.people,nextCursor:null} as ManagedDirectory;},
  async act(body:unknown){const {version:_v,grantRevision:_g,...rest}=body as Record<string,unknown>;const result=await host.act(rest);return result as unknown as ManagedOutcome;},
 };
}
export const hostUsersAccessApi=createHostUsersAccessApi('http://127.0.0.1:8787');
