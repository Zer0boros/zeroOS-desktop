import {AccountDeletionPending} from '../accountDeletion.js';
import {parseP3Json} from '../p3HttpProtocol.js';
import {MobileManagementError} from '../identityMobileApprovals.js';
import {ordinaryOperations} from '../ordinaryOperations.js';
import {acquireDataRootMutation} from '../dataRoot.js';
import {readP3PhoneInvitationBody} from '../p3PhoneInvitation.js';
import {P3_PHONE_INVITATION_ENDPOINT} from '../../shared/contracts/p3PhoneInvitation.js';
import {readP3EnrollmentBody} from '../p3Enrollment.js';
import {P3_SETUP_ENDPOINT,P3_ENROLL_ENDPOINT,P3_CONNECT_COPY,P3_CONNECT_ERROR_PREFIX} from '../../shared/contracts/p3Setup.js';
import {P3ConnectRefusal} from '../p3EasySetup.js';
import {P3_NETWORK_STATUS_ENDPOINT,P3_NETWORK_CONTROL_ENDPOINT,P3_NETWORK_CONTROL_ACTIONS,P3_NETWORK_COPY,type P3NetworkControlAction} from '../../shared/contracts/p3NetworkStatus.js';
import {hostRunState,HOST_SETTINGS_LOCKED_CODE,HOST_SETTINGS_LOCKED_COPY} from '../hostRunState.js';
import {p3NetworkStatus,p3NetworkSourceFor} from '../p3NetworkStatus.js';
import {PRIVATE_CONNECTION_ENDPOINT} from '../../shared/contracts/privateConnection.js';
import {PRIVATE_CA_CERTIFICATE_ENDPOINT,PRIVATE_CA_UNAVAILABLE} from '../../shared/contracts/privateCa.js';
import {PRIVATE_DNS_STATUS_ENDPOINT} from '../../shared/contracts/privateDns.js';
import type {RequiredRootBinding} from '../identitySelection.js';
import {HOST_BAD_RESPONSE_ENDPOINT} from '../../shared/contracts/promptFilterFeedback.js';
import {HOST_USERS_ACCESS_ENDPOINT} from '../../shared/contracts/hostUsersAccess.js';
import {macRb3, RB3_MAC_GETS, RB3_MAC_POSTS} from './helper2Rb3.js';
// /identity/* routes (P1). The launcher bearer has already been checked as transport by
// the caller; it is never human identity here. Identity resolves its own server-owned
// session from the HttpOnly identity cookie, ignores client-claimed actor/context, and
// re-checks the session immediately before delivering anything (late-delivery fence).
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { URL } from 'node:url';
import { IDENTITY_ENDPOINTS, IDENTITY_UNAVAILABLE } from '../../shared/contracts/identity.js';
import { OPERATION_KINDS, PasskeyCapacityRefusal, type IdentityRuntime, type IdentityTicket, type Operation, type OperationKind } from '../identity.js';
import { cookieValue, identityCookieName, CONTENT_UI_ORIGIN, TRUSTED_UI_ORIGIN } from '../requestGuard.js';
import type { ReadJson, SendJson } from './types.js';

export type IdentityRouteContext = { req: IncomingMessage; res: ServerResponse; url: URL; sendJson: SendJson; readJson: ReadJson };

export const isIdentityPath = (pathname: string) => pathname === '/identity' || pathname.startsWith('/identity/');

const GETS = new Set<string>([IDENTITY_ENDPOINTS.context, IDENTITY_ENDPOINTS.directory, IDENTITY_ENDPOINTS.sessions, IDENTITY_ENDPOINTS.activity, PRIVATE_CONNECTION_ENDPOINT, P3_SETUP_ENDPOINT, P3_NETWORK_STATUS_ENDPOINT, HOST_USERS_ACCESS_ENDPOINT, HOST_BAD_RESPONSE_ENDPOINT, PRIVATE_CA_CERTIFICATE_ENDPOINT, PRIVATE_DNS_STATUS_ENDPOINT, ...RB3_MAC_GETS]);
const POSTS = new Set<string>([IDENTITY_ENDPOINTS.review, IDENTITY_ENDPOINTS.commit, P3_PHONE_INVITATION_ENDPOINT, PRIVATE_CONNECTION_ENDPOINT, P3_SETUP_ENDPOINT, P3_NETWORK_CONTROL_ENDPOINT, P3_ENROLL_ENDPOINT, HOST_USERS_ACCESS_ENDPOINT, ...RB3_MAC_POSTS]);
// Fields of the shared AccessOperation contract. Anything else (actor, context, principal…) is refused.
const OPERATION_FIELDS = new Set(['kind', 'targetId', 'expectedRevision', 'sessionId', 'grants', 'invitee', 'delegationId']);

class BadRequest extends Error {}
/** Host bodies preserve duplicate rejection before ordinary JSON parsing can erase fields. */
async function readHostBody(req:IncomingMessage){let size=0,raw:Buffer|undefined;const chunks:Buffer[]=[];try{for await(const chunk of req){const b=Buffer.from(chunk);size+=b.length;if(size>8192)throw new BadRequest('Request too large.');chunks.push(b);}raw=Buffer.concat(chunks);return parseP3Json(raw,8192,true);}catch{throw new BadRequest('Invalid host request.');}finally{raw?.fill(0);chunks.forEach(b=>b.fill(0));}}


function closedObject(value: unknown, required: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequest('A JSON object is required.');
  const keys = Object.keys(value);
  if (keys.length !== required.length || !required.every((key) => keys.includes(key))) throw new BadRequest('Unexpected or missing fields.');
  return value as Record<string, unknown>;
}

/** Normalized, field-ordered operation so review and commit compare exactly. */
function parseOperation(value: unknown): Operation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequest('An operation is required.');
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) if (!OPERATION_FIELDS.has(key)) throw new BadRequest(`Unsupported operation field: ${key.slice(0, 40)}.`);
  if (!OPERATION_KINDS.includes(raw.kind as OperationKind)) throw new BadRequest('Unknown operation.');
  const text = (key: string) => {
    if (raw[key] === undefined) return undefined;
    if (typeof raw[key] !== 'string' || !(raw[key] as string).length || (raw[key] as string).length > 80) throw new BadRequest(`Invalid ${key}.`);
    return raw[key] as string;
  };
  const operation: Operation = { kind: raw.kind as OperationKind };
  const targetId = text('targetId'); if (targetId !== undefined) operation.targetId = targetId;
  if (raw.expectedRevision !== undefined) {
    if (!Number.isSafeInteger(raw.expectedRevision) || (raw.expectedRevision as number) < 0) throw new BadRequest('Invalid expectedRevision.');
    operation.expectedRevision = raw.expectedRevision as number;
  }
  const sessionId = text('sessionId'); if (sessionId !== undefined) operation.sessionId = sessionId;
  return operation;
}

function parseSessionsScope(url: URL): { own: true } | { personId: string } {
  const entries = [...url.searchParams.entries()];
  if (entries.length !== 1) throw new BadRequest('Exactly one of scope=own or personId is required.');
  const [[key, value]] = entries;
  if (key === 'scope' && value === 'own') return { own: true };
  if (key === 'personId' && value.length > 0 && value.length <= 80) return { personId: value };
  throw new BadRequest('Exactly one of scope=own or personId is required.');
}

/** Routes that serve only the Mac admin session (each also re-checks context and audience below). */
export function isMacAdminIdentityRoute(pathname: string): boolean {
  return pathname === P3_PHONE_INVITATION_ENDPOINT || pathname === PRIVATE_CONNECTION_ENDPOINT || pathname === P3_SETUP_ENDPOINT || pathname === P3_NETWORK_STATUS_ENDPOINT || pathname === P3_NETWORK_CONTROL_ENDPOINT || pathname === P3_ENROLL_ENDPOINT || pathname === HOST_USERS_ACCESS_ENDPOINT || pathname === HOST_BAD_RESPONSE_ENDPOINT || pathname === PRIVATE_CA_CERTIFICATE_ENDPOINT || pathname === PRIVATE_DNS_STATUS_ENDPOINT
    || (RB3_MAC_GETS as readonly string[]).includes(pathname) || (RB3_MAC_POSTS as readonly string[]).includes(pathname);
}
/** 69169 N5: the one plain line for a refused invite key replacement (nothing about the key or why). */
export const P3_PROVIDER_REPLACE_REFUSED=P3_NETWORK_COPY.inviteKeyNotReplaced;
export const MAC_ADMIN_ROUTE_REFUSAL = 'This needs the Admin sign-in on this computer. You are signed in with a personal session, which cannot open it. Open zeroOS from its controller on this computer. Nothing changed.';

// RB3 r5 A2: the removed preview and management routes fall to the 404 below (rb3-r6 B3: the ignored preview parameter is gone).
export function createIdentityRouteHandler(runtime: IdentityRuntime, binding?:RequiredRootBinding, stopped?:import('../supervisor.js').StoppedHostConfiguration) {
  // Last unconfirmed browser address submission for this handler only.
  // Never keep an address, request, raw error, credential or persistent record.
  let browserFailureAt: string | undefined;
  return async function handleIdentity({ req, res, url, sendJson, readJson }: IdentityRouteContext): Promise<void> {
    const method = (req.method ?? '').toUpperCase();
    const known = method === 'GET' ? GETS.has(url.pathname) : method === 'POST' ? POSTS.has(url.pathname) : false;
    if (!known) {
      sendJson(res, GETS.has(url.pathname) || POSTS.has(url.pathname) ? 405 : 404, { ok: false, error: { message: 'Not found' } });
      return;
    }
    // Closed reduction on the existing endpoint. Never a client claim of authority.
    const contextRead = url.pathname === IDENTITY_ENDPOINTS.context;
    const contentOnly = contextRead && (url.search === '?scope=content'||req.headers.origin===CONTENT_UI_ORIGIN);
    if (contextRead && url.search && url.search!=='?scope=content') {
      sendJson(res, 400, { ok: false, code: 'ZEROOS-IDENTITY-004', error: { message: 'Only scope=content is supported.' } }); return;
    }
    const reason = runtime.unavailableReason();
    if (reason) { sendJson(res, 200, { ok: true, data: { status: 'unavailable', reason, state: runtime.state } }); return; }

    // Identity metadata/operations may use Admin; content-only sessions retain only
    // their own metadata and sign-out. Never switch context after awaiting a body.
    const token = cookieValue(req.headers.cookie, identityCookieName(req.headers.origin));
    if (contextRead) {
      const data = runtime.observeContext(token, contentOnly);
      // Synchronous projection + delivery: no await, activity refresh or W1 ticket.
      if (data) sendJson(res, 200, { ok: true, data });
      else sendJson(res, 401, { ok: false, code: 'ZEROOS-IDENTITY-001', error: { message: IDENTITY_UNAVAILABLE.noSession } });
      return;
    }
    // Fix 6: a Mac admin route never falls back to the personal ticket. A live personal session gets a
    // clear refusal instead of being admitted (and then refused later with a generic message).
    const adminRoute = isMacAdminIdentityRoute(url.pathname);
    const ticket = adminRoute ? runtime.admit(token, 'admin') : runtime.admit(token, 'admin') ?? runtime.admit(token, 'personal');
    if (!ticket) {
      if (adminRoute && runtime.observeContext(token)) {
        sendJson(res, 403, { ok: false, code: 'ZEROOS-IDENTITY-003', error: { message: MAC_ADMIN_ROUTE_REFUSAL } });
        return;
      }
      sendJson(res, 401, { ok: false, code: 'ZEROOS-IDENTITY-001', error: { message: IDENTITY_UNAVAILABLE.noSession } });
      return;
    }
    const deliver = (status: number, body: unknown) => {
      if (!ticket.valid()) {
        sendJson(res, 401, { ok: false, code: 'ZEROOS-IDENTITY-002', error: { message: 'This identity session ended. Nothing was delivered.' } });
        return;
      }
      sendJson(res, status, body);
    };
    const adminOnly = () => deliver(403, { ok: false, code: 'ZEROOS-IDENTITY-003', error: { message: 'Admin access on this computer is required. Open zeroOS on this computer.' } });
    const abort = new AbortController();
    const disconnected = () => abort.abort();
    const closed = () => { if (!res.writableFinished) disconnected(); };
    req.once('aborted', disconnected);
    res.once('close', closed);
    if (req.aborted || res.destroyed) disconnected();
    try {
      if(url.pathname===P3_PHONE_INVITATION_ENDPOINT){
        if(!binding||req.headers.origin!==TRUSTED_UI_ORIGIN||ticket.session.context!=='admin'||ticket.session.audience!=='host-local'||url.search)return adminOnly();
        // M5: refuse before reading the body or preparing anything while the phone link is not READY.
        if(!runtime.phoneLinkReady())return deliver(503,{ok:false,code:'ZEROOS-P3-NOT-READY',error:{message:P3_NETWORK_COPY.invitePhoneLinkNotReady}});
        // Parse/prepare failures never use the legacy management route's no-change wording.
        let delivery:()=>import('../../shared/contracts/p3PhoneInvitation.js').P3PhoneInvitationResult;
        try{delivery=await runtime.prepareSealedDeviceInvitation(ticket,binding,await readP3PhoneInvitationBody(req),abort.signal);}
        catch{delivery=()=>({status:'not-created'});}
        if(!abort.signal.aborted){const data=delivery();deliver(data.status==='prepared'?200:409,{ok:true,data});}
        return;
      }
      if(url.pathname===P3_ENROLL_ENDPOINT){
        if(!binding||!stopped||req.headers.origin!==TRUSTED_UI_ORIGIN||ticket.session.context!=='admin'||ticket.session.audience!=='host-local'||url.search)return adminOnly();
        try{const data=await runtime.enrollP3Node(ticket,binding,await readP3EnrollmentBody(req),abort.signal,stopped);if(!abort.signal.aborted)deliver(200,{ok:true,data});}
        catch{if(!abort.signal.aborted)deliver(403,{ok:false,error:{message:'Node enrollment was not confirmed. A node or partial state may remain. Restart zeroOS before inspection.'}});}
        return;
      }
      if(url.pathname===P3_NETWORK_STATUS_ENDPOINT){
        // 69169 N1: read-only, same guard as p3-setup (Mac admin session, trusted UI origin, host-local, no query).
        if(!binding||req.headers.origin!==TRUSTED_UI_ORIGIN||ticket.session.context!=='admin'||ticket.session.audience!=='host-local'||url.search)return adminOnly();
        let data:ReturnType<typeof p3NetworkStatus>|undefined;
        try{const network=p3NetworkSourceFor(runtime);if(network)data=p3NetworkStatus(network,browserFailureAt);}catch{data=undefined;}
        return data?deliver(200,{ok:true,data}):deliver(503,{ok:false,error:{message:P3_NETWORK_COPY.statusUnavailable}});
      }
      if(url.pathname===P3_NETWORK_CONTROL_ENDPOINT){
        // 69169 C1: Phone access On/Off and Restart phone link, live while zeroOS runs. Same guard as the status read.
        if(!binding||req.headers.origin!==TRUSTED_UI_ORIGIN||ticket.session.context!=='admin'||ticket.session.audience!=='host-local'||url.search)return adminOnly();
        const plain=(status:number,code:string,message:string)=>deliver(status,{ok:false,code,error:{message}});
        const notWorking=()=>plain(503,'ZEROOS-NETWORK-503',P3_NETWORK_COPY.unavailable);
        const busy=()=>plain(409,'ZEROOS-NETWORK-BUSY',P3_NETWORK_COPY.busy);
        let action:P3NetworkControlAction;
        try{const body=closedObject(await readHostBody(req),['action']);if(!(P3_NETWORK_CONTROL_ACTIONS as readonly unknown[]).includes(body.action))throw new BadRequest('action');action=body.action as P3NetworkControlAction;}
        catch{return plain(400,'ZEROOS-NETWORK-400',P3_NETWORK_COPY.badRequest);}
        const network=p3NetworkSourceFor(runtime),control=network?.control?.();
        if(!network||!control||!control.available())return notWorking();
        // No ordinary-operations lease: a phone-link action never touches the data root, so it must not mark the
        // session running (that would demand integrity validation, a recovery hold, at the next start). The wrapper
        // serializes its own actions; a Supervisor transition in flight is refused as busy.
        if(hostRunState()==='changing')return busy();
        let result:Awaited<ReturnType<typeof control.act>>;
        try{result=await control.act(action);}catch{result='unavailable';}
        if(result==='busy')return busy();
        if(result==='off')return plain(409,'ZEROOS-NETWORK-OFF',P3_NETWORK_COPY.off);
        if(result==='unavailable')return notWorking();
        let status:ReturnType<typeof p3NetworkStatus>|undefined;try{status=p3NetworkStatus(network,browserFailureAt);}catch{status=undefined;}
        return deliver(200,{ok:true,data:{result,...(status?{status}:{})}});
      }
      if(url.pathname===PRIVATE_CA_CERTIFICATE_ENDPOINT){
        // 205 S8-e (gate §9.3, D6): read-only, same guard as p3-setup GET (Mac admin session, trusted UI origin, host-local, no query).
        // The identity routes are served only by the host API listener; the private (tailnet) listener has its own closed route set.
        if(!binding||req.headers.origin!==TRUSTED_UI_ORIGIN||ticket.session.context!=='admin'||ticket.session.audience!=='host-local'||url.search)return adminOnly();
        try{const data=await runtime.privateCaCertificate(ticket,binding);if(!abort.signal.aborted)deliver(200,{ok:true,data});}
        catch{if(!abort.signal.aborted)deliver(403,{ok:false,error:{message:PRIVATE_CA_UNAVAILABLE}});}
        return;
      }
      if(url.pathname===PRIVATE_DNS_STATUS_ENDPOINT){
        // 206 route 2 (S8-d): read-only, same guard as the certificate GET (Mac admin session, trusted UI origin, host-local, no query).
        if(!binding||req.headers.origin!==TRUSTED_UI_ORIGIN||ticket.session.context!=='admin'||ticket.session.audience!=='host-local'||url.search)return adminOnly();
        try{const data=await runtime.privateDnsStatus(ticket,binding);if(!abort.signal.aborted)deliver(200,{ok:true,data});}
        catch{if(!abort.signal.aborted)deliver(403,{ok:false,error:{message:'Name service status unavailable.'}});}
        return;
      }
      if(url.pathname===P3_SETUP_ENDPOINT){
        if(!binding||req.headers.origin!==TRUSTED_UI_ORIGIN||ticket.session.context!=='admin'||ticket.session.audience!=='host-local'||url.search)return adminOnly();
        let replace=false;
        try{const body=method==='POST'&&stopped?await readHostBody(req):undefined;const operation=body&&typeof body==='object'?(body as {operation?:unknown}).operation:undefined;
          replace=operation==='replace-provider'||operation==='provider';
          const data=method==='GET'?await runtime.p3SetupView(ticket,binding):stopped?await runtime.configureP3Setup(ticket,binding,body,abort.signal,stopped):null;
          if(!data)throw Error('Stopped host configuration owner unavailable.');if(!abort.signal.aborted)deliver(200,{ok:true,data});
        }catch(error){if(!abort.signal.aborted)deliver(403,error instanceof P3ConnectRefusal
          // L262: fixed refusal copy with optional bounded names for earlier setup objects.
          ?{ok:false,code:P3_CONNECT_ERROR_PREFIX+error.code,error:{message:P3_CONNECT_COPY[error.code]},...(error.cleanup?{cleanup:error.cleanup}:{})}
          :{ok:false,error:{message:replace?P3_PROVIDER_REPLACE_REFUSED:P3_NETWORK_COPY.setupNotConfirmed}});}
        return;
      }
      if(url.pathname===PRIVATE_CONNECTION_ENDPOINT){
        if(!binding||req.headers.origin===CONTENT_UI_ORIGIN||ticket.session.context!=='admin'||ticket.session.audience!=='host-local'||url.search)return adminOnly();
        // 69169 C1 / A5.1-1: Home network and Expert (Browser address) settings are read-only while zeroOS runs.
        // Refused before the body is read; the stopped-host owner below stays the authority when this is 'off'/'unknown'.
        if(method==='POST'){const run=hostRunState();if(run==='running'||run==='changing')return deliver(409,{ok:false,code:HOST_SETTINGS_LOCKED_CODE,error:{message:HOST_SETTINGS_LOCKED_COPY}});}
        let browserSave=false;
        try{
          const input=method==='POST'&&stopped?await readJson(req):undefined;
          browserSave=!!input&&typeof input==='object'&&!Array.isArray(input)&&
            Object.keys(input).length===3&&Object.hasOwn(input,'configurationSha256')&&
            Object.hasOwn(input,'expectedRevision')&&Object.hasOwn(input,'profile');
          const data=method==='GET'?runtime.privateConnectionSetup(ticket,binding):stopped?await runtime.configurePrivateConnection(ticket,binding,input,abort.signal,stopped):null;
          if(!data)throw Error('Stopped host configuration owner unavailable.');
          if(!abort.signal.aborted)deliver(200,{ok:true,data});
        }catch{
          if(browserSave&&!abort.signal.aborted)browserFailureAt=new Date().toISOString();
          if(!abort.signal.aborted)deliver(403,{ok:false,error:{message:'Private connection configuration was not confirmed. Refresh status; a restart may be required. No service was started.'}});}
        return;
      }
      if(url.pathname===HOST_BAD_RESPONSE_ENDPOINT){
        if(!binding||req.headers.origin!==TRUSTED_UI_ORIGIN||ticket.session.context!=='admin'||ticket.session.audience!=='host-local'||url.search)return adminOnly();
        try{deliver(200,{ok:true,data:{version:1,reports:runtime.hostBadResponses(ticket,binding)}});}
        catch{deliver(503,{ok:false,error:{message:'Bad response reports are unavailable.'}});}
        return;
      }
      if(url.pathname===HOST_USERS_ACCESS_ENDPOINT){
        if(!binding||req.headers.origin===CONTENT_UI_ORIGIN||ticket.session.context!=='admin'||ticket.session.audience!=='host-local'||url.search)return adminOnly();
        const body=method==='POST'?await readHostBody(req):undefined;
        if(body&&typeof body==='object'&&'action' in body&&body.action==='set-prompt-filter'){
          if(req.headers.origin!==TRUSTED_UI_ORIGIN)return adminOnly();
          let ordinary:ReturnType<typeof ordinaryOperations.acquire>=null,rootLease:(()=>void)|null=null;
          try {
            ordinary=ordinaryOperations.acquire();if(!ordinary)throw Error('busy');
            rootLease=acquireDataRootMutation();if(!rootLease)throw Error('busy');
            await ordinary.prepare();
            const data=await runtime.hostManage(ticket,body,binding,abort.signal);
            if(!abort.signal.aborted)deliver(200,{ok:true,data});
          }catch {
            if(!abort.signal.aborted)deliver(409,{ok:false,error:{message:'The prompt filter change was not confirmed. Refresh Users & Access.'}});
          }finally{rootLease?.();ordinary?.release();}
          return;
        }
        if(body&&typeof body==='object'&&('action' in body)&&(body.action==='phone-invite'||body.action==='phone-invite-status')){
          let ordinary:ReturnType<typeof ordinaryOperations.acquire>=null,rootLease:(()=>void)|null=null;
          try{const input=closedObject(body,['action','request']);if(req.headers.origin!==TRUSTED_UI_ORIGIN)throw new MobileManagementError('MOBILE_NOT_PERMITTED');
            if(input.action==='phone-invite'){ordinary=ordinaryOperations.acquire();if(!ordinary)throw new MobileManagementError('MOBILE_BUSY');rootLease=acquireDataRootMutation();if(!rootLease)throw new MobileManagementError('MOBILE_BUSY');await ordinary.prepare();}
            const raw=Buffer.from(JSON.stringify(input.request)),data=input.action==='phone-invite'?await runtime.hostCreateMobileInvitation(ticket,binding,raw,abort.signal):runtime.hostMobileInvitationStatus(ticket,binding,raw);
            if(!abort.signal.aborted)deliver(200,{ok:true,data});
          }catch(error){if(!abort.signal.aborted){const failure=error instanceof MobileManagementError?error:new MobileManagementError(error instanceof BadRequest?'MOBILE_INVALID':'MOBILE_UNKNOWN');deliver(failure.status,failure.body);}}
          finally{rootLease?.();ordinary?.release();}return;
        }
        try{const data=method==='GET'?runtime.hostUsersView(ticket,binding):await runtime.hostManage(ticket,body,binding,abort.signal);if(!abort.signal.aborted)deliver(200,{ok:true,data});}
        catch(error){if(!abort.signal.aborted)deliver(409,{ok:false,error:{message:error instanceof PasskeyCapacityRefusal||error instanceof AccountDeletionPending?error.message:'Not done. Nothing changed. Refresh and try again; zeroOS on this computer may ask you to unlock once.'}});}
        return;
      }
      if((RB3_MAC_GETS as readonly string[]).includes(url.pathname)){
        // RB3 L4 (Helper2): Mac-admin data routes; same guard and authority proof as users-access (inside macRb3).
        const r=await macRb3(runtime,ticket,binding,{method,pathname:url.pathname,search:url.search,origin:req.headers.origin,contentOrigin:CONTENT_UI_ORIGIN,signal:abort.signal,readBody:()=>readJson(req)});
        if(!abort.signal.aborted)deliver(r.status,r.body);
        return;
      }
      await route(ticket, url, method === 'POST' ? await readJson(req) : null, deliver, adminOnly, runtime, abort.signal);
    } catch (error) {
      if (error instanceof BadRequest || error instanceof SyntaxError) deliver(400, { ok: false, code: 'ZEROOS-IDENTITY-004', error: { message: error.message } });
      else throw error;
    } finally {
      req.off('aborted', disconnected);
      res.off('close', closed);
      ticket.release();
    }
  };
}

async function route(
  ticket: IdentityTicket, url: URL, body: Record<string, unknown> | null,
  deliver: (status: number, body: unknown) => void, adminOnly: () => void, runtime: IdentityRuntime, signal: AbortSignal,
) {
  if (url.pathname !== IDENTITY_ENDPOINTS.sessions && url.search) throw new BadRequest('This endpoint takes no query parameters.');
  switch (url.pathname) {
    case IDENTITY_ENDPOINTS.context:
      return deliver(200, { ok: true, data: runtime.context(ticket) });
    case IDENTITY_ENDPOINTS.directory: {
      const data = runtime.directory(ticket);
      return data ? deliver(200, { ok: true, data }) : adminOnly();
    }
    case IDENTITY_ENDPOINTS.sessions: {
      const data = runtime.sessionsFor(ticket, parseSessionsScope(url));
      return data ? deliver(200, { ok: true, data }) : adminOnly();
    }
    case IDENTITY_ENDPOINTS.activity: {
      const data = runtime.activity(ticket);
      return data ? deliver(200, { ok: true, data }) : adminOnly();
    }
    case IDENTITY_ENDPOINTS.review: {
      const input = closedObject(body, ['operation']);
      const operation = parseOperation(input.operation);
      if (operation.kind === 'review-hold' && ticket.session.context !== 'admin') return adminOnly();
      return deliver(200, { ok: true, data: runtime.review(ticket, operation) });
    }
    case IDENTITY_ENDPOINTS.commit: {
      const input = closedObject(body, ['operation', 'operationId']);
      if (typeof input.operationId !== 'string' || input.operationId.length > 80) throw new BadRequest('Invalid operationId.');
      const operation = parseOperation(input.operation);
      if (operation.kind === 'review-hold' && ticket.session.context !== 'admin') return adminOnly();
      return deliver(200, { ok: true, data: await runtime.commit(ticket, operation, input.operationId, signal) });
    }
  }
}
