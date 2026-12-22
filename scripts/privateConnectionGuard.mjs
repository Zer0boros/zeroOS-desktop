// Offline guard for scripts/private-connection-setup.mjs (installed production build): runs
// scripts/private_connection_offline.py with the release's own Python (as identitySelection.ts does). It selects first, checks a
// clean OFF and free product ports, then takes the maintenance, launcher and installation locks and holds them until release()
// closes its stdin. Resolves {ok:true,release} once held, or {ok:false,reason} (nothing held).
import path from 'node:path';
import {spawn} from 'node:child_process';

export function releasePython(release){return path.join(release,'runtime/python/bin/zeroos-python');}

export function holdOfflineGuard(release,{dryRun=false,python=releasePython(release),timeoutMs=30000}={}){
 return new Promise(resolve=>{
  let child;
  try{child=spawn(python,['-E','-s','-B',path.join(release,'scripts/private_connection_offline.py'),release,...(dryRun?['--dry-run']:[])],{stdio:['pipe','pipe','pipe']});}
  catch{resolve({ok:false,reason:'the release Python could not be started'});return;}
  let out='',settled=false;
  const exited=new Promise(done=>child.once('close',done));
  const finish=value=>{if(settled)return;settled=true;clearTimeout(timer);resolve(value);};
  const timer=setTimeout(()=>{child.kill('SIGKILL');finish({ok:false,reason:'the offline check did not answer in time'});},timeoutMs);
  child.stderr.resume();
  child.once('error',()=>finish({ok:false,reason:'the release Python could not be started'}));
  child.stdout.on('data',chunk=>{
   out+=chunk;const line=out.split('\n')[0];if(!out.includes('\n'))return;
   let v=null;try{v=JSON.parse(line);}catch{}
   if(v?.ok===true)finish({ok:true,workspace:v.workspace,release:async()=>{child.stdin.end();await exited;}});
   else{child.stdin.end();finish({ok:false,reason:typeof v?.reason==='string'?v.reason:'the offline check refused'});}
  });
  child.once('close',()=>finish({ok:false,reason:'the offline check ended without an answer'}));
 });
}
