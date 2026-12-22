// Fix 6: a Mac admin identity route never falls back to the personal ticket (server/routes/identity.ts).
// Real createIdentityRouteHandler and real identity runtime (privateListenerFixture); a content-only host
// session has a live personal ticket and no admin ticket.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {createIdentityRouteHandler,isMacAdminIdentityRoute,MAC_ADMIN_ROUTE_REFUSAL} from './routes/identity.js';
import {privateListenerFixture} from './privateListener.fixture.js';
import {readJson} from './identity.fixture.js';
import {withStoppedHostConfiguration} from './supervisor.js';
import {PRIVATE_CONNECTION_ENDPOINT} from '../shared/contracts/privateConnection.js';
import {HOST_USERS_ACCESS_ENDPOINT} from '../shared/contracts/hostUsersAccess.js';
import {RB3_MAC_GETS} from './routes/helper2Rb3.js';
import {IDENTITY_ENDPOINTS} from '../shared/contracts/identity.js';
type F=Awaited<ReturnType<typeof privateListenerFixture>>;
async function call(f:F,endpoint:string,token:string|undefined){
 const req=Object.assign(Readable.from([Buffer.from('{}')]),{method:'GET',headers:{origin:'http://127.0.0.1:8080',...(token?{cookie:`zeroos_identity=${token}`}:{})}}) as IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:Record<string,unknown>={};
 await createIdentityRouteHandler(f.identity,f.binding,withStoppedHostConfiguration)({req,res,url:new URL(endpoint,'http://127.0.0.1:8787'),readJson,sendJson:(_r,s,b)=>{status=s;value=b as Record<string,unknown>;}});
 return {status,value,message:(value.error as {message?:string}|undefined)?.message};
}
const ADMIN_ROUTES=[PRIVATE_CONNECTION_ENDPOINT,HOST_USERS_ACCESS_ENDPOINT,...RB3_MAC_GETS];

test('every Mac admin route refuses a personal-only session with the clear message',async t=>{
 const f=await privateListenerFixture(t);
 const personal=await f.identity.issueHostSession({description:'zer0 [content-only]'});
 assert.equal(f.identity.admit(personal.token,'admin'),null,'fixture: no admin ticket');
 const own=f.identity.admit(personal.token,'personal');assert.ok(own,'fixture: a live personal ticket');own!.release();
 for(const route of ADMIN_ROUTES){
  assert.ok(isMacAdminIdentityRoute(route),route);
  const r=await call(f,route,personal.token);
  assert.equal(r.status,403,route);assert.equal(r.value.code,'ZEROOS-IDENTITY-003',route);assert.equal(r.message,MAC_ADMIN_ROUTE_REFUSAL,route);
 }
 assert.match(MAC_ADMIN_ROUTE_REFUSAL,/Admin sign-in on this computer/);assert.match(MAC_ADMIN_ROUTE_REFUSAL,/personal session/);
});

test('the admin session still opens the admin routes; no session is still 401',async t=>{
 const f=await privateListenerFixture(t);
 const r=await call(f,HOST_USERS_ACCESS_ENDPOINT,f.host.token);assert.equal(r.status,200,JSON.stringify(r.value));
 const none=await call(f,HOST_USERS_ACCESS_ENDPOINT,undefined);assert.equal(none.status,401);assert.equal(none.value.code,'ZEROOS-IDENTITY-001');
});

test('non-admin identity routes keep the personal fallback (context is still answered)',async t=>{
 const f=await privateListenerFixture(t);
 const personal=await f.identity.issueHostSession({description:'zer0 [content-only]'});
 assert.equal(isMacAdminIdentityRoute(IDENTITY_ENDPOINTS.sessions),false);
 const r=await call(f,`${IDENTITY_ENDPOINTS.sessions}?scope=own`,personal.token);assert.equal(r.status,200,JSON.stringify(r.value));
});
