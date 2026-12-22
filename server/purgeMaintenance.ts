import { ordinaryOperations } from './ordinaryOperations.js';
import { acquireDataRootMutation } from './dataRoot.js';
import { readConfig } from './config.js';
import { purgeClock } from './purgeClock.js';
import { commitExpiryPurge } from './projectPurge.js';
import { projects } from './projects.js';
import {withPersonalCapture} from './personalContentQueue.js';
import {readContentLayout} from './contentLayout.js';
import { flushConversationWrites,expirePersonalChats } from './conversations.js';
import { flushMemoryWrites } from './memory.js';
import { deviceRegistry } from './deviceDetails.js';

let timer:ReturnType<typeof setInterval>|undefined;
let running=false,epoch=0;
let fault:string|null=null;
let personalCursor={identity:'',next:0};
export function purgeMaintenanceFault(){return fault;}
export function closePurgeMaintenance(){epoch++;if(timer)clearInterval(timer);timer=undefined;purgeClock.beginSession();}
/** Supervisor only starts this after READY; every write is owned by shutdown's drain. */
export function startPurgeMaintenance(isRunning:()=>boolean, isReady:()=>boolean=isRunning){
 if(timer)return;
 const generation=epoch;
 let ticks=0;
 timer=setInterval(()=>{
  if(running||!isRunning())return;
  const owner=ordinaryOperations.acquireBackground();if(!owner)return;
  const rootLease=acquireDataRootMutation();if(!rootLease){owner.release();return;}
  running=true;
  void (async()=>{
   let gate:ReturnType<typeof ordinaryOperations.beginCapture>=null;
   try{
    await owner.prepare();const config=await readConfig(),root=config.dataRoot;
    const state=await purgeClock.status(root);
    if(state.confirmationRequired)return;
    // Bounded scan every minute; the 1s observations establish clock continuity.
    if(++ticks%60!==0||!isReady())return;
    gate=ordinaryOperations.beginCapture(owner);if(!gate)return;
    await gate.drain();
    await Promise.all([projects.flush(),flushConversationWrites(),flushMemoryWrites()]);
    if(epoch!==generation||!isReady())return;
    // RB3 L4 N-3b (X review §7): forget cached device last-seen only when this pass actually purged something.
    const purged=await commitExpiryPurge(root);if(purged.chats>0||purged.projects>0)await deviceRegistry.forget();
    const layout=config.layoutVersion===2?readContentLayout(root,2):null;
    if(layout)await withPersonalCapture(root,async capture=>{const identity=JSON.stringify([root,layout.storeId,layout.epoch,layout.descriptorDigest]);if(personalCursor.identity!==identity)personalCursor={identity,next:0};const result=await expirePersonalChats(capture,layout,personalCursor.next,()=>{if(epoch!==generation||!isReady())throw Error('Personal expiry lifecycle changed.');});personalCursor.next=result.next;});
    fault=null;
   }catch(error){fault=error instanceof Error?error.message:'Purge maintenance is paused.';}
   finally{gate?.release();rootLease();owner.release();running=false;}
  })();
 },1000);
 timer.unref();
}
