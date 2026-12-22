import {productMust} from './codingProductForms.js';
import {parseProductAction} from './codingProductActionForms.js';
import type {CodingProductRead} from './codingProductRead.js';
type StopTarget={executionId:string;sessionId:string;incarnation:string};
type Owners={existing:(root:string)=>{stop:(target:StopTarget)=>Promise<unknown>}|undefined;read:CodingProductRead};
export async function stopProductCaller(root:string,target:StopTarget,owners?:Owners){
 parseProductAction('stop',target);if(!owners){const {existingCodingCallerBackend}=await import('./codingCallerBootstrap.js'),{createProductRead}=await import('./codingProductRead.js');owners={existing:existingCodingCallerBackend,read:createProductRead({liveTarget:(r,id)=>existingCodingCallerBackend(r)?.liveTarget(id)??null})};}
 const backend=owners.existing(root);productMust(backend,'SOURCE_UNAVAILABLE');await backend.stop(target);return owners.read(root,'execution',{executionId:target.executionId,limit:25,cursor:null});
}
