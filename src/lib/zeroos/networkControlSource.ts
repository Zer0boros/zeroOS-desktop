/** Network page (A5.1-1) phone-link controls: Phone access On/Off and Restart phone link.
 *  Real C1 route: POST /identity/p3-network-control (server-69169 79237bdf), Admin session on this computer only,
 *  body exactly {action}. No native confirmation step: the Admin session is the one sign-in.
 *  Failures carry a kind; the page shows one plain line with a small PA- code, never the raw server or transport text. */
import {assertP3NetworkStatus,P3_NETWORK_CONTROL_ENDPOINT,type P3NetworkControlAction,type P3NetworkStatus} from '../../../shared/contracts/p3NetworkStatus';

export type NetworkControlAction=P3NetworkControlAction;
export type NetworkControlResult={result:'done'|'not-working';status:P3NetworkStatus|null};
export type NetworkControlFailureKind='busy'|'off'|'bad-request'|'unavailable'|'signed-out'|'not-allowed'|'malformed'|'transport';
export class NetworkControlError extends Error{
 readonly code:string;
 constructor(readonly kind:NetworkControlFailureKind,status?:number){
  const code=kind==='busy'?'PA-BUSY':kind==='off'?'PA-OFF':kind==='bad-request'?'PA-400':kind==='signed-out'?'PA-401':kind==='not-allowed'?'PA-403'
   :kind==='unavailable'?`PA-${status&&status>=400&&status<600?status:503}`:kind==='malformed'?'PA-BAD':'PA-NET';
  super(`Phone access control failed (${code}).`);this.code=code;
 }
}
export type NetworkControlSource={readonly kind:'stub'|'c1';act(action:NetworkControlAction,signal:AbortSignal):Promise<NetworkControlResult>};

const WHAT:Record<NetworkControlAction,string>={'phone-access-on':'turn phone access on','phone-access-off':'turn phone access off',restart:'restart the phone link'};
/** The one visible line for a failed control. Anything that is not a NetworkControlError reads as a transport failure. */
export function networkControlFailureText(action:NetworkControlAction,error:unknown):string{
 const e=error instanceof NetworkControlError?error:new NetworkControlError('transport'),what=WHAT[action];
 const line=e.kind==='busy'?`zeroOS couldn't ${what} because phone access is already changing. Try again in a minute.`
  :e.kind==='off'?`zeroOS couldn't ${what} because phone access is off. Turn on phone access first.`
  :e.kind==='bad-request'?`zeroOS couldn't ${what} because it didn't understand the request. Reload this page, then try again; if it stays, update zeroOS.`
  :e.kind==='signed-out'?`zeroOS couldn't ${what} because the sign-in on this computer ended. Sign in again, then try again.`
  :e.kind==='not-allowed'?`zeroOS couldn't ${what} because this sign-in isn't the Admin sign-in. Sign in as Admin on this computer, then try again.`
  :e.kind==='unavailable'?`zeroOS couldn't ${what} right now. Try again after turning zeroOS off and on.`
  :e.kind==='malformed'?`zeroOS couldn't tell whether it could ${what}, because the reply didn't make sense. Run checks again; if it stays, update zeroOS.`
  :`zeroOS couldn't reach its own service to ${what}. Check zeroOS is still on, then try again.`;
 return `${line} Code ${e.code}`;
}
/** A finished action whose fresh phone link did not start (200, result not-working). */
/** 205 S8-b item 3: the Phone connection line above now says what to do for the way it stopped. */
export const CONTROL_NOT_WORKING="The phone link didn't start. The line under Phone connection says what to do next.";

const CODES:Record<string,NetworkControlFailureKind>={'ZEROOS-NETWORK-BUSY':'busy','ZEROOS-NETWORK-OFF':'off','ZEROOS-NETWORK-400':'bad-request','ZEROOS-NETWORK-503':'unavailable'};
const API='http://127.0.0.1:8787';
export function createNetworkControlSource(base:string,request:typeof fetch=(...args)=>fetch(...args)):NetworkControlSource{
 return {
  kind:'c1',
  async act(action,signal){
   let response:Response;
   try{response=await request(base+P3_NETWORK_CONTROL_ENDPOINT,{method:'POST',credentials:'include',cache:'no-store',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({action})});}
   catch{throw new NetworkControlError('transport');}
   let envelope:{ok?:unknown;code?:unknown;data?:{result?:unknown;status?:unknown}}|undefined;
   try{envelope=await response.json() as typeof envelope;}catch{envelope=undefined;}
   if(!response.ok){
    const kind=typeof envelope?.code==='string'?CODES[envelope.code]:undefined;
    if(kind)throw new NetworkControlError(kind,response.status);
    if(response.status===401)throw new NetworkControlError('signed-out');
    if(response.status===403)throw new NetworkControlError('not-allowed');
    if(response.status===400)throw new NetworkControlError('bad-request');
    throw new NetworkControlError('unavailable',response.status);
   }
   const data=envelope?.data;
   if(envelope?.ok!==true||!data||typeof data!=='object'||Object.keys(data).some(k=>k!=='result'&&k!=='status')||(data.result!=='done'&&data.result!=='not-working'))throw new NetworkControlError('malformed');
   if(data.status===undefined)return {result:data.result,status:null};
   try{assertP3NetworkStatus(data.status);}catch{throw new NetworkControlError('malformed');}
   return {result:data.result,status:data.status};
  },
 };
}
export const networkControlSource:NetworkControlSource=createNetworkControlSource(API);
