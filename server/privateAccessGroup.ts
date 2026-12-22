/** Invocation only: the existing Supervisor owns this group; each resource keeps its custody. */
import type {PrivateTransportFailure,PrivateTransportResource} from './privateTransport.js';

export function combinePrivateAccess(legacy:PrivateTransportResource,p3?:PrivateTransportResource):PrivateTransportResource {
 if(!p3)return legacy;
 let attempted=false,terminal=false,stopClean=false;
 let startTask:Promise<void>|undefined,stopTask:Promise<void>|undefined;
 let listener:((reason?:PrivateTransportFailure)=>void)|undefined;
 const notify=(reason?:PrivateTransportFailure)=>{try{listener?.(reason);}catch{/* Observation cannot control lifecycle. */}};
 legacy.onFailure?.(()=>notify());p3.onFailure?.(()=>notify('p3-unavailable'));
 const refused=()=>Error('Private access requires a fresh composition.');
 return {
  selected:legacy.selected!==false||p3.selected!==false,
  // An attempted owner can retain files/work after child loss or rejected start.
  running:()=>legacy.running()||p3.running()||(attempted||!!stopTask)&&!stopClean,
  // M5: pass the child-owned phone link state through unchanged; a p3 without one is never 'ready'.
  readiness:()=>{try{const value=p3.readiness?.();return value==='ready'||value==='configured'||value==='starting'?value:'failed';}catch{return 'failed';}},
  onFailure(fn){listener=fn;},
  start(){
   if(attempted||terminal)return Promise.reject(refused());
   attempted=true;
   startTask=Promise.resolve().then(async()=>{
    if(terminal)throw refused();
    await legacy.start();if(terminal)throw refused();
    try{await p3.start();}catch(error){if(!terminal)notify('p3-unavailable');throw error;}
    if(terminal)throw refused();
   });
   return startTask;
  },
  stop(){
   if(stopTask)return stopTask;
   terminal=true;
   let resolve!:()=>void,reject!:(error:unknown)=>void;
   stopTask=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});
   const invoke=(resource:PrivateTransportResource)=>{try{return Promise.resolve(resource.stop());}catch(error){return Promise.reject(error);}};
   // Invoke both immediately. Deferring either invocation can deadlock a held startup lease.
   const stops=[invoke(legacy),invoke(p3)];
   void (async()=>{
    const results=await Promise.allSettled(stops);await startTask?.catch(()=>{});
    const errors=results.flatMap(result=>result.status==='rejected'?[result.reason]:[]);
    if(legacy.running()||p3.running())errors.push(Error('Private resource remains running.'));
    if(errors.length)throw new AggregateError(errors,'Private transport retirement unconfirmed.');
    stopClean=true;
   })().then(resolve,reject);
   return stopTask;
  },
 };
}
