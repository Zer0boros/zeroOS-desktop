// One-way invalidation only. Never transmit text, session IDs or approvals.
const eventName='zer0:forget-draft';
export function forgetCodingDraft(){
 if(typeof window==='undefined')return;
 window.dispatchEvent?.(new Event(eventName));
 if(typeof window.BroadcastChannel!=='function')return;
 try{
  const channel=new window.BroadcastChannel(eventName);
  channel.postMessage(null);
  channel.close();
 }catch{/* Local invalidation still applies in a restricted web view. */}
}
export function onForgetCodingDraft(forget:()=>void){
 window.addEventListener(eventName,forget);
 let channel:BroadcastChannel|undefined;
 try{
  if(typeof window.BroadcastChannel==='function'){
   channel=new window.BroadcastChannel(eventName);
   channel.onmessage=forget;
  }
 }catch{/* The local listener remains active. */}
 return ()=>{window.removeEventListener(eventName,forget);channel?.close();};
}
