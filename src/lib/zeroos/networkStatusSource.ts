/** Network page (A5.1-1) data source. THE ONLY PLACE the page gets phone-link status from.
 *  Real N1 read: GET /identity/p3-network-status (server-69169 c902e146), Mac admin session only, closed schema 1.
 *  The status type IS the N1 contract type and every response goes through assertP3NetworkStatus.
 *  Connected phones are not part of N1; they are not wired here yet (phones() resolves null and the page hides the card).
 *  Nothing here may hold a secret, key, tailnet name, account, address or phone-side code (NETWORK-SPEC §4). */
import {assertP3NetworkStatus,P3_NETWORK_STATUS_ENDPOINT,type P3NetworkStatus} from '../../../shared/contracts/p3NetworkStatus';
import type {PersonDevice} from '../../../shared/contracts/helper2Rb3';

export type NetworkStatus=P3NetworkStatus;
export type PhoneConnectionState=NetworkStatus['phoneConnection']['state'];
export type ConnectedPhone=Pick<PersonDevice,'id'|'name'|'online'|'lastSeenAt'>;
export type NetworkStatusSource={
 /** 'n1' = the real status read; 'stub' only for test fixtures. A test pins this. */
 readonly kind:'stub'|'n1';
 load(signal:AbortSignal):Promise<NetworkStatus>;
 /** null = not wired on this page (the card is hidden). */
 phones(signal:AbortSignal):Promise<ConnectedPhone[]|null>;
 /** Signs the phone out of zeroOS (spec §2 "Remove phone", today's sign-out part). Not wired in the stub. */
 removePhone(id:string,signal:AbortSignal):Promise<void>;
};

const T=(minutesAgo:number,now=Date.now())=>new Date(Math.floor((now-minutesAgo*60_000)/1000)*1000).toISOString();
/** A closed-schema status fixture with plain values, for tests and rendered checks only. */
export function stubNetworkStatus(state:PhoneConnectionState='ready',now=Date.now(),over:{settings?:NetworkStatus['settings'];phoneAccess?:NetworkStatus['phoneAccess']}={}):NetworkStatus{
 const setUp=state!=='not-set-up',running=state==='ready'||state==='starting';
 const v:NetworkStatus={
  schema:1,control:'hosted',
  network:{type:'private-phone-network',control:'hosted',selfHosted:'disabled'},
  phoneConnection:{state,stopReason:state==='not-working'?'needs-sign-in':null,stopStage:state==='not-working'?'needs-login':null},
  readiness:{started:running,setupDone:setUp,listening:state==='ready',phonesReached15m:state==='ready'?3:0,networkRules:'not-checked'},
  health:setUp?{control:'ok',derp:'ok',net:'up',at:T(1,now)}:null,
  phoneLink:{readyAt:state==='ready'?T(80,now):null,lastStop:setUp?{stage:'needs-login',at:T(1200,now)}:null,joined:setUp?12:0,lastJoinAt:setUp?T(60,now):null,
   turnedAwaySinceLastJoin:0,lastTurnedAway:null,certificateExpiresAt:setUp?'2027-02-10T00:00:00.000Z':null,certificateRenewal:setUp?'ok':null},
  turnedAway:{drops:{},refusals:{}},
  keys:{serverJoinKey:setUp?'used-at-setup':'not-set',inviteClient:setUp?{state:'saved',masked:'••••3f2a'}:{state:'not-saved',masked:null}},
  identity:{hostname:'zeroos.home.arpa',serverTag:setUp?'tag:zeroos-server-srvabcdefghijklmnop':null,phoneTag:setUp?'tag:zeroos-phone-srvabcdefghijklmnop':null},
  homeNetwork:{reachable:'not-checked'},
  invitesCanBeMade:state==='ready',
  removalCleanup:{enabled:false},
  // server-69169 lane 3 (C1): the saved Phone access choice and whether Home network / Expert settings can change now.
  phoneAccess:over.phoneAccess!==undefined?over.phoneAccess:setUp?{setting:state==='off'?'off':'on',change:'idle',controls:'available',lastChange:null}:null,
  settings:over.settings??{homeNetwork:'editable',expert:'editable'},
  log:setUp?[{at:T(20,now),line:'[private] phone link ready'},{at:T(26,now),line:'[private] phone link started'}]:[],
 };
 assertP3NetworkStatus(v);
 return v;
}

/** Ruling r2-0: the reader of this page IS the Admin, so a failed read never says "Contact your Admin". Each kind is a short
 *  plain line: what failed, why when known, and what to try, plus a small code. Never the raw transport or server text. */
export type NetworkStatusFailureKind='signed-out'|'not-allowed'|'unavailable'|'malformed'|'transport';
export class NetworkStatusError extends Error{
 readonly code:string;
 constructor(readonly kind:NetworkStatusFailureKind,status?:number){
  const code=kind==='signed-out'?'N1-401':kind==='not-allowed'?'N1-403':kind==='unavailable'?`N1-${status&&status>=400&&status<600?status:503}`:kind==='malformed'?'N1-BAD':'N1-NET';
  super(`Network status read failed (${code}).`);this.code=code;
 }
}
const WHY:Record<NetworkStatusFailureKind,string>={
 'signed-out':"zeroOS couldn't read the network status because the sign-in on this computer ended. Sign in again, then run checks again.",
 'not-allowed':"zeroOS couldn't read the network status because this sign-in isn't the Admin sign-in. Sign in as Admin on this computer, then run checks again.",
 'unavailable':"zeroOS couldn't read the network status. Try turning zeroOS off and on, then run checks again.",
 'malformed':"zeroOS couldn't understand the network status it got back. Try restarting zeroOS; if it stays, update zeroOS.",
 // r2-copy (Design): true on the zeroOS-off screen too; the code sits in the line.
 'transport':"Checks couldn't finish (N1-NET). Try again.",
};
/** The one visible line for a failed status read. Anything that is not a NetworkStatusError reads as a transport failure. */
export function networkStatusFailureText(error:unknown):string{
 const e=error instanceof NetworkStatusError?error:new NetworkStatusError('transport');
 return e.kind==='transport'?WHY.transport:`${WHY[e.kind]} Code ${e.code}`;
}
const API='http://127.0.0.1:8787';
export function createNetworkStatusSource(base:string,request:typeof fetch=(...args)=>fetch(...args)):NetworkStatusSource{
 return {
  kind:'n1',
  async load(signal){
   let response:Response;
   try{response=await request(base+P3_NETWORK_STATUS_ENDPOINT,{credentials:'include',cache:'no-store',signal});}
   catch{throw new NetworkStatusError('transport');} // never the raw transport text
   if(response.status===401)throw new NetworkStatusError('signed-out');
   if(response.status===403)throw new NetworkStatusError('not-allowed');
   if(!response.ok)throw new NetworkStatusError('unavailable',response.status);
   let envelope:{ok?:unknown;data?:unknown};
   try{envelope=await response.json() as {ok?:unknown;data?:unknown};}catch{throw new NetworkStatusError('malformed');}
   if(envelope?.ok!==true)throw new NetworkStatusError('malformed');
   try{assertP3NetworkStatus(envelope.data);}catch{throw new NetworkStatusError('malformed');}
   return envelope.data;
  },
  async phones(signal){if(signal.aborted)throw new NetworkStatusError('transport');return null;},
  async removePhone(){throw Error('Remove is not wired yet.');},
 };
}
export const networkStatusSource:NetworkStatusSource=createNetworkStatusSource(API);
