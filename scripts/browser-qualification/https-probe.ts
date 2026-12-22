/** Connection05 in-page probe (opt-in harness only; never a Personal asset). Injected with CDP Runtime.evaluate into the real page:
 * it uses the page's own non-exportable IndexedDB key and the browser-managed HttpOnly cookie. It does not intercept or synthesize responses. */
import {PersonalClient,PersonalRequestError,browserIdentity} from '../../client/personalClient';
type Outcome={ok:true;data:unknown}|{ok:false;kind:string;message:string};
async function call(method:string,target:string,body?:unknown,sessionId?:string):Promise<Outcome>{
 const identity=await browserIdentity(location.origin),resume=await identity.readResume(),client=new PersonalClient(undefined,location.origin);
 await client.useBrowserKey(identity.key);const id=sessionId??resume?.sessionId;if(id)client.acceptSession(id);
 try{return {ok:true,data:method==='GET'?await client.read(target):await client.write(target,body,method)};}
 catch(e){return {ok:false,kind:e instanceof PersonalRequestError?e.kind:'error',message:String((e as Error).message)};}
}
async function raw(method:string,target:string,headers:Record<string,string>={},body?:string){
 try{const r=await fetch(target,{method,headers,body,credentials:'same-origin',cache:'no-store',redirect:'manual'});return {status:r.status,text:(await r.text()).slice(0,160)};}
 catch(e){return {status:0,text:'transport: '+String((e as Error).message)};}
}
async function storage(){
 const names=(await indexedDB.databases()).map(d=>d.name);if(!names.includes('zeroos-personal-browser-v1'))return {database:false,resume:null,credential:false};
 const identity=await browserIdentity(location.origin),resume=await identity.readResume();return {database:true,resume:resume?{sessionId:resume.sessionId,expiresAt:resume.expiresAt}:null,credential:!!identity.credentialId};
}
Object.assign(globalThis,{__h05probe:{call,raw,storage}});
