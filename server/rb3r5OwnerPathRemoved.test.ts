// RB3 r5 A1/A2 (AUDITOR-RULINGS-SWEEP): the owner-personal principal path is removed. No implicit owner Super, no
// all-features bypass, no per-person check skip; /identity/owner-management and /identity/personal-preview fall to the
// normal unknown-route refusal.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {createIdentityRouteHandler}=await import('./routes/identity.js');
const {IDENTITY_ROUTE_TABLE}=await import('../shared/contracts/identityRoutes.js');
const {personalFeatureEnabled,personalRouteAllowed}=await import('./identity.js');
const OWNER_ID='owner-personal' as const;
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
type Runtime=Parameters<typeof createIdentityRouteHandler>[0];
async function call(method:string,pathname:string){
  let status=0,body:unknown=null;const handler=createIdentityRouteHandler({} as Runtime);
  await handler({req:{method,headers:{}} as never,res:{} as never,url:new URL(pathname,'http://127.0.0.1:8787'),sendJson:(_r,s,b)=>{status=s;body=b;},readJson:async()=>({})});
  return {status,body};
}
test('A2: removed identity routes answer exactly like an unknown identity route',async()=>{
  const unknown=await call('GET','/identity/no-such-route');assert.equal(unknown.status,404);
  for(const path of ['/identity/owner-management','/identity/personal-preview'])for(const method of ['GET','POST'])
    assert.deepEqual(await call(method,path),unknown,`${method} ${path}`);
  assert.equal(IDENTITY_ROUTE_TABLE.some(r=>r.path==='/identity/owner-management'||r.path==='/identity/personal-preview'),false);
});
test('A1: the owner-personal principal no longer skips the per-person feature check',()=>{
  const scope={principal:OWNER_ID,storeId:'store-not-live',accountRevision:1};
  assert.equal(personalFeatureEnabled(scope,'chat'),false);
  assert.equal(personalRouteAllowed(scope,'/conversations'),false);
});
// rb3-r5 ruling 16: the owner-personal phone session test was deleted; the account no longer exists.
