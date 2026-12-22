import assert from 'node:assert/strict';
import test from 'node:test';
import {pauseStudioContent,revalidateStudioAccess} from '../src/lib/zeroos/studioAccess.js';
const storage={getItem:()=>null,setItem(){},removeItem(){}};
Object.assign(globalThis,{localStorage:storage,window:{localStorage:storage,sessionStorage:storage,addEventListener(){},removeEventListener(){}}});
const {useZeroOS}=await import('../src/lib/zeroos/store.js');
const {conversationDurability}=await import('../src/lib/zeroos/conversationApi.js');
const conversation={id:'synthetic',title:'Synthetic',createdAt:1,updatedAt:1,messages:[{id:'q',role:'user' as const,content:'Synthetic',createdAt:1}]};
const workspace={access:'user' as const,revision:1,conversations:[conversation],currentId:conversation.id};
async function allowed(){
 const original=globalThis.fetch;globalThis.fetch=async input=>String(input).endsWith('/health')?Response.json({ok:true,service:'zeroos-supervisor-api'}):Response.json({data:{status:'ready',context:{account:'studio',sessionId:'synthetic',writer:'ok',subcontexts:{content:true,admin:true}}}});
 try{await revalidateStudioAccess();}finally{globalThis.fetch=original;}
 useZeroOS.setState({access:'user',lifecycle:'ready',conversations:[conversation],currentId:conversation.id});
}
test('B1 legacy hydration cannot commit issued fields after its save crosses an access change',async t=>{
 await allowed();t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true,data:{exists:false,workspace:{...workspace,revision:0,conversations:[]}}}));
 t.mock.method(conversationDurability,'save',async()=>{pauseStudioContent();return {...workspace,conversations:[{...conversation,experience:'zeroos' as const}]};});
 assert.equal(await useZeroOS.getState().hydrateConversations('user'),false);
 assert.equal(useZeroOS.getState().conversations[0].experience,undefined);
});
test('B1 explicit server reload cannot publish after its read crosses an access change',async t=>{
 await allowed();t.mock.method(globalThis,'fetch',async()=>{pauseStudioContent();return Response.json({ok:true,data:{exists:true,workspace:{...workspace,conversations:[{...conversation,title:'STALE'}]}}});});
 await useZeroOS.getState().resolveConversations('user').catch(()=>undefined);
 assert.equal(useZeroOS.getState().conversations[0].title,'Synthetic');
});
