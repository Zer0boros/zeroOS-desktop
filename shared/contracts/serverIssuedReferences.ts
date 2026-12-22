/** Reusable preservation for server-issued message references. No output storage. */
type Message={id:string;[key:string]:unknown};
type Conversation={id:string;messages:Message[]};
function equal(a:unknown,b:unknown):boolean{
 if(a===b)return true;if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
 const x=a as Record<string,unknown>,y=b as Record<string,unknown>,keys=Object.keys(x);
 return keys.length===Object.keys(y).length&&keys.every(k=>Object.hasOwn(y,k)&&equal(x[k],y[k]));
}
export function serverIssuedReferenceConflict(before:Conversation[],after:Conversation[],keys:readonly string[]=['workRef'],issuance?:(conversationId:string,index:number,previous:Message|undefined,next:Message)=>boolean):string|null{
 for(const c of before){const next=after.find(n=>n.id===c.id);for(const [i,m] of c.messages.entries()){
  if(keys.some(k=>Object.hasOwn(m,k))&&(!next||!equal(m,next.messages[i])&&!(next.messages[i]&&issuance?.(c.id,i,m,next.messages[i]))))return 'A server-linked message cannot be removed, moved or changed.';
 }}
 for(const c of after)for(const [i,m] of c.messages.entries()){
  if(!keys.some(k=>Object.hasOwn(m,k)))continue;
  const old=before.find(b=>b.id===c.id)?.messages[i];
  if(equal(old,m))continue;if(!issuance?.(c.id,i,old,m))return 'A server-issued message reference cannot be forged or rebound.';
 }
 return null;
}
