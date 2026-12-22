import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {hostFixture} from './testSupport/identityHost.js';
import {raw,UI} from './testSupport/identityConsequenceFixture.js';

const day = 24 * 60 * 60 * 1000;
const mint = (f: Awaited<ReturnType<typeof hostFixture>>) =>
  raw<{entry:string}>(f.origin+'/session/entry','POST',{'x-zeroos-session':f.launcher});
const exchange = (origin:string,entry:string) =>
  fetch(origin+'/session',{headers:{Origin:UI,'X-ZeroOS-Launcher-Entry':entry}});

test('launcher entry requires private authority and is consumed at most once',async t=>{
  const f = await hostFixture(0,true);t.after(f.close);
  const forged = {Host:new URL(f.origin).host,Origin:UI};
  for (const headers of [forged,{...forged,'x-zeroos-session':f.launcher},
    {Cookie:'zeroos_session='+f.launcher},{'x-zeroos-session':f.launcher,'Sec-Fetch-Site':'same-site'}]) {
    const refused = await raw(f.origin+'/session/entry','POST',headers as Record<string,string>);
    assert.equal(refused.status,403);
    assert.equal(refused.cookie,'');
  }
  const withBody=await raw(f.origin+'/session/entry','POST',{'x-zeroos-session':f.launcher},{});
  assert.equal(withBody.status,403);
  const missing=await raw(f.origin+'/session','GET',forged);
  assert.equal(missing.status,401);
  assert.equal(missing.cookie,'');
  const invalid=await exchange(f.origin,randomBytes(32).toString('base64url'));
  assert.equal(invalid.status,401);
  assert.equal(invalid.headers.get('Set-Cookie'),null);
  const issued=await mint(f);
  assert.equal(issued.status,200);
  assert.equal(issued.cookie,'');
  const entry=issued.json.entry;
  const wrongOrigin=await fetch(f.origin+'/session',{headers:{Origin:'http://127.0.0.1:8090','X-ZeroOS-Launcher-Entry':entry}});
  assert.equal(wrongOrigin.status,401);
  assert.equal(wrongOrigin.headers.get('Set-Cookie'),null);
  const claims=await Promise.all([exchange(f.origin,entry),exchange(f.origin,entry)]);
  assert.deepEqual(claims.map(r=>r.status).sort(),[204,401]);
  assert.equal(claims.find(r=>r.status===401)?.headers.get('Set-Cookie'),null);
});

test('launcher entry expires, while an established cookie lasts beyond 24 hours until Supervisor restart',async t=>{
  let now=100;
  const f=await hostFixture(0,true,undefined,'ready',{now:()=>now});t.after(f.close);
  const expired=(await mint(f)).json.entry;
  now+=60_000;
  const rejected=await exchange(f.origin,expired);
  assert.equal(rejected.status,401);
  assert.equal(rejected.headers.get('Set-Cookie'),null);
  const active=await exchange(f.origin,(await mint(f)).json.entry);
  assert.equal(active.status,204);
  const header=active.headers.get('Set-Cookie') ?? '';
  assert.equal(/^zeroos_session=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/$/.test(header),true);
  const Cookie=header.split(';',1)[0];
  now+=day+1;
  const verified=await raw(f.origin+'/session','GET',{Origin:UI,Cookie});
  assert.equal(verified.status,204);
  assert.equal(verified.cookie,'');
  const unspent=(await mint(f)).json.entry;
  await f.restart();
  assert.equal((await raw(f.origin+'/session','GET',{Origin:UI,Cookie})).status,401);
  assert.equal((await exchange(f.origin,unspent)).status,401);
});

test('Identity enabled, uninitialized and unreadable never mint legacy entries',async t=>{
  for (const state of ['ready','uninitialized','unreadable'] as const) {
    const f=await hostFixture(0,false,undefined,state);
    try {
      const refused=await mint(f);
      assert.equal(refused.status,404);
      assert.equal(refused.cookie,'');
      const result=await exchange(f.origin,randomBytes(32).toString('base64url'));
      assert.equal(result.status,401);
      assert.equal(result.headers.get('Set-Cookie'),null);
    } finally {
      await f.close();
    }
  }
});
