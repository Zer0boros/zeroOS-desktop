/** Explicit host configuration only. Observes this Mac; never selects peers or changes Tailscale. */
import {execFile} from 'node:child_process';
import {isIP} from 'node:net';
import {parsePrivateRouteBinding,type PrivateRouteBinding} from '../shared/contracts/privateConnection.js';

export function parsePrivateRouteStatus(value:unknown):PrivateRouteBinding {
 const status=value as {BackendState?:unknown;Self?:{ID?:unknown;TailscaleIPs?:unknown};CurrentTailnet?:{MagicDNSSuffix?:unknown}}|null;
 if(!status||status.BackendState!=='Running'||!status.Self||!status.CurrentTailnet||!Array.isArray(status.Self.TailscaleIPs)||!status.Self.TailscaleIPs.every(ip=>typeof ip==='string'&&isIP(ip)!==0))throw Error('This computer’s private route is unavailable.');
 const ipv4=status.Self.TailscaleIPs.filter(ip=>isIP(ip)===4);
 if(ipv4.length!==1)throw Error('This computer’s private route is ambiguous.');
 return parsePrivateRouteBinding({version:1,nodeId:status.Self.ID,tailnetDnsName:status.CurrentTailnet.MagicDNSSuffix,ipv4:ipv4[0]});
}
type ObserveOptions={timeout:number;maxBuffer:number;signal?:AbortSignal;env:NodeJS.ProcessEnv};
type StatusRunner=(file:string,args:string[],options:ObserveOptions)=>Promise<string>;
const runStatus:StatusRunner=(file,args,options)=>new Promise((resolve,reject)=>{
 execFile(file,args,{...options,encoding:'utf8'},(error,stdout)=>error?reject(Error('This computer’s private route is unavailable.')):resolve(stdout));
});
/** Fixed executable/argv, bounded once per explicit action/check; injected runner is for synthetic qualification. */
export async function observePrivateRoute(signal?:AbortSignal,runner:StatusRunner=runStatus):Promise<unknown>{
 if(signal?.aborted)throw Error('Configuration cancelled.');
 const raw=await runner('/Applications/Tailscale.app/Contents/MacOS/Tailscale',['status','--json'],{timeout:15000,maxBuffer:1024*1024,signal,env:{...process.env,TAILSCALE_BE_CLI:'1'}});
 if(signal?.aborted||Buffer.byteLength(raw)>1024*1024)throw Error('Private route observation unavailable.');
 return JSON.parse(raw) as unknown;
}
