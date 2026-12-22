/** HTTP-only error boundary: resolver errors never expose filesystem details. */
import {resolveContentPartition,type ContentScope} from './contentPartition.js';
import type {IdentityTicket} from './identity.js';
import type {RequiredRootBinding} from './identitySelection.js';
export async function resolveContentPartitionHttp(ticket:IdentityTicket,binding:RequiredRootBinding,signal?:AbortSignal):Promise<
 {ok:true;scope:ContentScope}|{ok:false;status:403;body:{ok:false;code:'ZEROOS-CONTENT-PARTITION';error:{message:string}}}
> {
 try{return {ok:true,scope:await resolveContentPartition(ticket,binding,signal)};}
 catch{return {ok:false,status:403,body:{ok:false,code:'ZEROOS-CONTENT-PARTITION',error:{message:'Content partition unavailable.'}}};}
}
