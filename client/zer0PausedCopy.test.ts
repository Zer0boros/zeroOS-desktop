// Kitty c10 G6: the ZER0 paused screen (ZER0Shell, access enabled but content not allowed) shows neutral
// copy: heading "Content paused" and access messages without the retired account label. The whole
// visible text of the screen is compared exactly. Loopback fetch stub only; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ZER0Shell} from '../src/zer0/ZER0Shell';
import {studioAccess,revalidateStudioAccess,observeStudioFetch} from '../src/lib/zeroos/studioAccess';
const HELD='Content is held or ended. Review in Users & Access, then use fresh trusted host entry.';
const NO_SESSION='Sign-in has ended or is absent. Re-enter through the trusted local controller. The service is reachable.';
const ENDED='Content access ended. Rechecking access on this Mac…';
const screenText=(message:string)=>`ZER0|Content paused|${message}|Use the trusted local controller for fresh entry or recovery. No content is displayed.|Check access again`;
const visible=(html:string)=>html.replace(/<[^>]+>/g,'|').replace(/&amp;/g,'&').split('|').map(s=>s.trim()).filter(Boolean).join('|');
const context=(content:boolean)=>Response.json({data:{status:'ready',context:{account:'studio',sessionId:'synthetic',writer:'ok',subcontexts:{content,admin:true}}}});
async function withFetch(identity:()=>Response,run:()=>Promise<void>){
 const saved=globalThis.fetch;
 globalThis.fetch=(async (input:RequestInfo|URL)=>{const u=new URL(String(input));if(u.origin!=='http://127.0.0.1:8787')throw new Error('non-loopback');if(u.pathname==='/session')return new Response(null,{status:204});if(u.pathname==='/health')return Response.json({ok:true,service:'zeroos-supervisor-api'});if(u.pathname==='/identity/context')return identity();throw new Error(u.pathname);}) as typeof fetch;
 try{await run();}finally{globalThis.fetch=saved;}
}
test('G6: held content shows the neutral heading and message',async()=>withFetch(()=>context(false),async()=>{
 await revalidateStudioAccess();assert.equal(studioAccess.get().phase,'held');
 const html=renderToStaticMarkup(createElement(ZER0Shell));
 assert.match(html,/<h1>Content paused<\/h1>/);assert.equal(visible(html),screenText(HELD));
}));
test('G6: an ended sign-in shows the neutral message on the paused screen',async()=>withFetch(()=>Response.json({code:'ZEROOS-IDENTITY-001'},{status:401}),async()=>{
 await revalidateStudioAccess();assert.equal(studioAccess.get().phase,'no-session');
 assert.equal(visible(renderToStaticMarkup(createElement(ZER0Shell))),screenText(NO_SESSION));
}));
test('G6: a content refusal during use shows the neutral recheck message',async()=>withFetch(()=>context(true),async()=>{
 await revalidateStudioAccess();assert.equal(studioAccess.get().phase,'allowed');
 const target={fetch:(async()=>Response.json({code:'ZEROOS-IDENTITY-CONTENT'},{status:403})) as typeof fetch};const restore=observeStudioFetch(target);
 try{
  await target.fetch('http://127.0.0.1:8787/conversations').catch(()=>undefined);
  assert.equal(studioAccess.get().phase,'held');
  assert.equal(visible(renderToStaticMarkup(createElement(ZER0Shell))),screenText(ENDED));
 }finally{restore();}
 await new Promise(r=>setTimeout(r,20));
}));
