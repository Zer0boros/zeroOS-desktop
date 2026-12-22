/** Closed transport inventory. Forwarding headers never participate in authority. */
import {BAD_RESPONSE_ENDPOINT} from '../shared/contracts/promptFilterFeedback.js';
import {PERSONAL_SELF_DELETE} from '../shared/contracts/personalSelfDeletion.js';
import {parsePersonalToolRoute} from '../shared/contracts/personalToolRoute.js';
import {LEGACY_PRIVATE_AUTHORITY,type PrivateAuthority} from '../shared/contracts/privateConnection.js';
/** Legacy explicit-preview tuple only; the listener passes the process-selected authority. */
export const PRIVATE_ORIGIN=LEGACY_PRIVATE_AUTHORITY.origin;
export const PRIVATE_HOST=LEGACY_PRIVATE_AUTHORITY.host;
export const PRIVATE_COOKIE='__Host-zeroos_personal';
export const PRIVATE_BODY_LIMIT=1024*1024;
/** The only GET that renews idle session activity (privateListener admitRemote). W65: it needs a same-origin request context. */
export const ACTIVITY_TARGET='/context?activity=user';
export type PrivateRequest={method?:string;url?:string;rawHeaders:string[]};
export type PrivateRoute={kind:'static'|'auth'|'enrollment'|'deletion-status'|'protected';method:string;target:string;tool?:NonNullable<ReturnType<typeof parsePersonalToolRoute>>;headers:ReadonlyMap<string,string>};
const deny=():never=>{throw Error('Personal request unavailable.');};
/** RB3 L3: remote Restart / Safety Shutdown. Off unless the server flag (privateListener REMOTE_POWER_ROUTES) is on. */
export const PRIVATE_POWER_TARGETS=['/power/restart','/power/shutdown'] as const;
export function privateRequestGuard(req:PrivateRequest,personalReplies=false,authority:Pick<PrivateAuthority,'origin'|'host'|'personalTools'>=LEGACY_PRIVATE_AUTHORITY,remotePower=false,mobileApprovals=false):PrivateRoute {
 const headers=new Map<string,string>();
 for(let i=0;i<req.rawHeaders.length;i+=2){
  const key=req.rawHeaders[i].toLowerCase(),value=req.rawHeaders[i+1];
  if(value===undefined||headers.has(key)||/[\r\n\0]/.test(value))deny();headers.set(key,value);
 }
 if(headers.get('host')!==authority.host||headers.has('upgrade')||headers.has('transfer-encoding')||headers.has('expect')||headers.has('content-encoding'))deny();
 const method=req.method??'',target=req.url??'';
 const tool=authority.personalTools?parsePersonalToolRoute(method,target):null;
 let kind:PrivateRoute['kind'];
 if(method==='GET'&&['/','/personal.js','/personal.css'].includes(target))kind='static';
 else if(method==='POST'&&['/enroll/begin','/enroll/finish','/login/begin','/login/finish'].includes(target))kind='auth';
 // RB3 L4 delta 6: the waiting phone's approval check. No session exists yet; the signed X-ZeroOS-Enrollment proof is checked by enrollmentStatus.
 else if(method==='GET'&&target==='/enrollment/status')kind='enrollment';
 else if(mobileApprovals&&method==='POST'&&target===PERSONAL_SELF_DELETE.status)kind='deletion-status';
 else if(mobileApprovals&&method==='POST'&&(target===PERSONAL_SELF_DELETE.begin||target===PERSONAL_SELF_DELETE.finish))kind='protected';
 else if(mobileApprovals&&method==='POST'&&target===BAD_RESPONSE_ENDPOINT)kind='protected';
 else if(tool)kind='protected';
 else if(mobileApprovals&&method==='POST'&&['/users/approvals/challenge','/users/approvals/complete','/users/approvals/status','/users/phone-invitations','/users/phone-invitations/status'].includes(target))kind='protected';
 else if(method==='GET'&&['/context',ACTIVITY_TARGET,'/conversations?access=user','/conversations?access=user&view=active','/conversations?access=user&view=archived','/conversations?access=user&view=deleted','/projects','/users'].includes(target)||method==='GET'&&/^\/projects\/members\?projectId=[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(target)||method==='POST'&&['/logout','/conversations/create','/conversations/save','/conversations/archive','/conversations/delete','/conversations/restore','/projects/create'].includes(target)||method==='PATCH'&&/^\/projects\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(target))kind='protected';
 else if(method==='GET'&&/^\/users\?cursor=[A-Za-z0-9_-]{1,120}$/.test(target)||method==='POST'&&target==='/users/actions')kind='protected';
 else if(remotePower&&method==='POST'&&(PRIVATE_POWER_TARGETS as readonly string[]).includes(target))kind='protected';
 // RB3 L4 (Helper2): Super data reads and ordinary settings; authority is decided in routes/helper2Rb3.ts personalRb3().
 else if(method==='GET'&&(['/users/invites','/users/devices','/users/activity','/status/telemetry','/settings/ordinary'].includes(target)||/^\/users\/activity\?cursor=(?:0|[1-9][0-9]{0,5})$/.test(target))||method==='POST'&&target==='/settings/ordinary')kind='protected';
 else if(personalReplies&&(method==='POST'&&['/chat','/chat/cancel'].includes(target)||method==='GET'&&/^\/chat\/requests\?requestId=[a-zA-Z0-9_-]{1,200}$/.test(target)))kind='protected';
 else return deny();
 const origin=headers.get('origin');if(method==='GET'?origin!==undefined&&origin!==authority.origin:origin!==authority.origin)deny();
 // W65 (Connection07 gate amendment): the state-touching activity GET needs Origin equal to the authority origin (native
 // client), or no Origin with Sec-Fetch-Site exactly same-origin (same-origin browser fetch). Any other present
 // Sec-Fetch-Site refuses. Request-context defence only, never identity: cookie and signed proof are still required.
 if(method==='GET'&&target===ACTIVITY_TARGET){const site=headers.get('sec-fetch-site');if(site!==undefined&&site!=='same-origin'||origin===undefined&&site!=='same-origin')deny();}
 const length=headers.get('content-length');
 if(length!==undefined&&(!/^(0|[1-9][0-9]*)$/.test(length)||Number(length)>PRIVATE_BODY_LIMIT))deny();
 if(method==='GET'){if(length!==undefined&&length!=='0')deny();}
 else if(headers.get('content-type')!=='application/json'||headers.get('x-zeroos-personal')!=='1'||length===undefined)deny();
 const cookie=headers.get('cookie');
 if(kind==='deletion-status'&&(cookie!==undefined||headers.has('x-zeroos-proof')))deny();
 if(cookie!==undefined&&(!new RegExp('^'+PRIVATE_COOKIE+'=[A-Za-z0-9_-]{20,200}$').test(cookie)))deny();
 return {kind,method,target,headers,...(tool?{tool}:{})};
}
export const privateSecurityHeaders={
 'Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
 'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Permissions-Policy':'camera=(), microphone=(), geolocation=()',
};
