import {isPersonalPrincipal} from '../shared/contracts/registeredPrincipals.js';
import {conversationPartitionAccess,type ContentScope} from './contentPartition.js';
/** One physical partition queue across requests, sessions and Identity epochs. */
const writers=new Map<string,Promise<unknown>>();
export async function serializePersonalContent<T>(scope:ContentScope,work:()=>Promise<T>):Promise<T>{
 const binding=conversationPartitionAccess(scope);if(!isPersonalPrincipal(scope.principal))throw Error('Personal content required.');
 if(captures.has(binding.canonicalRoot))throw Error('Personal capture admission is closed.');
 const key=binding.root,previous=writers.get(key)??Promise.resolve();
 const next=previous.catch(()=>undefined).then(()=>{conversationPartitionAccess(scope);return work();});
 writers.set(key,next);try{return await next;}finally{if(writers.get(key)===next)writers.delete(key);}
}

// Canonical-root fence covers direct owners as well as HTTP admission. Closing
// admission precedes draining; no queued writer can enter behind the snapshot.
const captures=new Set<string>();
export type PersonalCapture=Readonly<{check():void}>;
const captureTokens=new WeakMap<object,string>();
export function personalCaptureRoot(token:PersonalCapture){const root=captureTokens.get(token);if(!root)throw Error('Personal capture ended or unissued.');token.check();return root;}
export async function withPersonalCapture<T>(root:string,work:(token:PersonalCapture)=>Promise<T>,options:{signal?:AbortSignal;timeoutMs?:number}={}):Promise<T>{
 options.signal?.throwIfAborted();
 if(captures.has(root))throw Error('Personal capture is already active.');
 captures.add(root);
 const token=Object.freeze({check(){if(captureTokens.get(token)!==root||!captures.has(root))throw Error('Personal capture ended.');options.signal?.throwIfAborted();}});captureTokens.set(token,root);
 const pending=Promise.all([...writers].filter(([key])=>key.startsWith(root+'/personal/')).map(([,write])=>write.catch(()=>undefined)));
 let timer:ReturnType<typeof setTimeout>|undefined,abort=()=>{};
 try{
  await Promise.race([pending,new Promise<never>((_resolve,reject)=>{
   abort=()=>reject(Error('Personal capture cancelled.'));
   options.signal?.addEventListener('abort',abort,{once:true});
   timer=setTimeout(()=>reject(Error('Personal writer did not settle before capture.')),options.timeoutMs??30000);
  })]);
  clearTimeout(timer);options.signal?.removeEventListener('abort',abort);options.signal?.throwIfAborted();
  return await work(token);
 }finally{clearTimeout(timer);options.signal?.removeEventListener('abort',abort);captureTokens.delete(token);captures.delete(root);}
}
