import { syntheticHostEntryAuthority, syntheticNativeConfirmation } from './identity.fixture.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIdentityRuntime, durableIdentityIO, initializeIdentityStore, type IdentityRuntime } from './identity.js';
import { startIdentityServer, type IdentityTestServer } from './identity.fixture.js';
import { validateSessionCredential, SESSION_COOKIE_NAME } from './requestGuard.js';
import { IDENTITY_COOKIE_NAME, IDENTITY_ENDPOINTS, IDENTITY_UNAVAILABLE } from '../shared/contracts/identity.js';

const LIFE = { admin: { idleMs: 60_000, absoluteMs: 600_000 }, personal: { idleMs: 60_000, absoluteMs: 600_000 } };
const LAUNCHER = 'launcher-secret-for-identity-route-tests-0001';

async function setup(t: test.TestContext, initialize = true) {
  const dir = await mkdtemp(join(tmpdir(), 'zeroos-identity-routes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  if (initialize) await initializeIdentityStore(dir);
  const runtime = createIdentityRuntime({ hostEntryAuthority: syntheticHostEntryAuthority, nativeConfirmation: syntheticNativeConfirmation, directory: dir, listenerAudience: 'host-local', lifetimes: LIFE, reviewTtlMs: 60_000 });
  await runtime.open();
  const server = await startIdentityServer({ runtime, launcherSecret: LAUNCHER });
  t.after(() => server.close());
  return { dir, runtime, server };
}
const issue = (runtime: IdentityRuntime, context: 'admin' | 'personal') => runtime.issueHostSession({ description: context === 'admin' ? 'Studio (test)' : 'Studio (test) [content-only]' });

async function call(server: IdentityTestServer, path: string, options: { identity?: string; launcher?: string | null; method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const cookies = [options.launcher === null ? '' : `${SESSION_COOKIE_NAME}=${options.launcher ?? LAUNCHER}`, options.identity ? `${IDENTITY_COOKIE_NAME}=${options.identity}` : ''].filter(Boolean).join('; ');
  const response = await fetch(`${server.base}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers: { ...(cookies ? { cookie: cookies } : {}), ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  return { status: response.status, body: await response.json() as { ok: boolean; code?: string; data?: any; error?: { message: string } } };
}

test('production composition (disabled) answers every endpoint unavailable with its state', async (t) => {
  const runtime = createIdentityRuntime({ hostEntryAuthority: syntheticHostEntryAuthority, nativeConfirmation: syntheticNativeConfirmation, directory: null, listenerAudience: 'host-local' });
  const server = await startIdentityServer({ runtime, launcherSecret: LAUNCHER });
  t.after(() => server.close());
  for (const path of [IDENTITY_ENDPOINTS.context, IDENTITY_ENDPOINTS.directory, `${IDENTITY_ENDPOINTS.sessions}?scope=own`, IDENTITY_ENDPOINTS.activity]) {
    assert.deepEqual((await call(server, path)).body.data, { status: 'unavailable', reason: IDENTITY_UNAVAILABLE.disabled, state: 'disabled' }, path);
  }
  const review = await call(server, IDENTITY_ENDPOINTS.review, { body: { operation: { kind: 'sign-out' } } });
  assert.equal(review.body.data.state, 'disabled');
});

test('the launcher bearer is transport only: never an identity, and required first', async (t) => {
  const { runtime, server } = await setup(t);
  const { token } = await issue(runtime, 'admin');
  const launcherOnly = await call(server, IDENTITY_ENDPOINTS.context);
  assert.deepEqual([launcherOnly.status, launcherOnly.body.code, launcherOnly.body.error?.message], [401, 'ZEROOS-IDENTITY-001', IDENTITY_UNAVAILABLE.noSession]);
  const identityOnly = await call(server, IDENTITY_ENDPOINTS.context, { identity: token, launcher: null });
  assert.deepEqual([identityOnly.status, identityOnly.body.code], [401, 'ZEROOS-SESSION-001']);
  const launcherAsIdentity = await call(server, IDENTITY_ENDPOINTS.context, { identity: LAUNCHER });
  assert.equal(launcherAsIdentity.status, 401, 'the launcher secret presented as an identity cookie is refused');
  const ok = await call(server, IDENTITY_ENDPOINTS.context, { identity: token });
  assert.deepEqual([ok.status, ok.body.data.context.principal, ok.body.data.context.context], [200, 'local-admin', 'admin']);
});

test('an identity token authorizes no legacy route', async (t) => {
  const { runtime, server } = await setup(t);
  const { token } = await issue(runtime, 'admin');
  assert.equal(validateSessionCredential({ cookie: `${IDENTITY_COOKIE_NAME}=${token}` }, LAUNCHER).ok, false, 'the launcher session check ignores the identity cookie');
  assert.equal(validateSessionCredential({ 'x-zeroos-session': token }, LAUNCHER).ok, false);
  const legacy = await call(server, '/permissions/status', { identity: token, launcher: null });
  assert.equal(legacy.status, 401);
});

test('project approval revocation requires Mac admin scope over HTTP', async (t) => {
  const { runtime, server } = await setup(t);
  const personal = await issue(runtime, 'personal');
  const admin = await issue(runtime, 'admin');
  const body = { projectId: 'synthetic-project' };
  const route = '/permissions/revoke-project';
  assert.equal((await call(server, route, { identity: personal.token, body })).status, 403);
  assert.equal((await call(server, route, { identity: admin.token, body })).status, 200);
  assert.equal((await call(server, route, { body })).status, 401);
});

test('client-claimed actor/context, seat labels and extra parameters confer nothing', async (t) => {
  const { runtime, server } = await setup(t);
  const { token } = await issue(runtime, 'personal');
  const forgedHeader = await call(server, IDENTITY_ENDPOINTS.directory, { identity: token, headers: { 'x-zeroos-context': 'admin', 'x-zeroos-principal': 'local-admin' } });
  assert.deepEqual([forgedHeader.status, forgedHeader.body.code], [403, 'ZEROOS-IDENTITY-003']);
  assert.equal((await call(server, `${IDENTITY_ENDPOINTS.directory}?access=admin`, { identity: token })).status, 400);
  assert.equal((await call(server, `${IDENTITY_ENDPOINTS.sessions}?personId=person_${'e'.repeat(32)}&scope=own`, { identity: token })).status, 400);
  assert.equal((await call(server, `${IDENTITY_ENDPOINTS.sessions}?personId=person_${'e'.repeat(32)}`, { identity: token })).status, 403);
  for (const operation of [{ kind: 'sign-out', actor: 'local-admin' }, { kind: 'sign-out', context: 'admin' }, { kind: 'review-hold', principal: 'local-admin' }]) {
    assert.equal((await call(server, IDENTITY_ENDPOINTS.review, { identity: token, body: { operation } })).status, 400, JSON.stringify(operation));
  }
  assert.equal((await call(server, IDENTITY_ENDPOINTS.review, { identity: token, body: { operation: { kind: 'sign-out' }, actor: 'local-admin' } })).status, 400);
  assert.equal((await call(server, IDENTITY_ENDPOINTS.review, { identity: token, body: { operation: { kind: 'make-admin' } } })).status, 400);
  assert.equal((await call(server, IDENTITY_ENDPOINTS.review, { identity: token, method: 'POST', body: undefined, headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await call(server, IDENTITY_ENDPOINTS.activity, { identity: token })).status, 403, 'activity is Admin-only');
  const own = await call(server, `${IDENTITY_ENDPOINTS.sessions}?scope=own`, { identity: token });
  assert.deepEqual(own.body.data.sessions.map((s: { audience: string }) => s.audience), ['host-local']);
});

test('review → commit over HTTP; replayed and duplicate requests are refused', async (t) => {
  const { runtime, server } = await setup(t);
  const { token } = await issue(runtime, 'personal');
  const operation = { kind: 'sign-out' };
  const reviewed = await call(server, IDENTITY_ENDPOINTS.review, { identity: token, body: { operation } });
  assert.equal(reviewed.body.data.status, 'ready');
  const operationId = reviewed.body.data.effect.operationId;
  const committed = await call(server, IDENTITY_ENDPOINTS.commit, { identity: token, body: { operation, operationId } });
  assert.deepEqual([committed.status, committed.body.data.status], [200, 'confirmed'], 'the operation\'s own response follows its own revocation');
  assert.equal((await call(server, IDENTITY_ENDPOINTS.context, { identity: token })).status, 401, 'replay after logout');
  assert.equal((await call(server, IDENTITY_ENDPOINTS.commit, { identity: token, body: { operation, operationId } })).status, 401);
});

test('a request still streaming when its session is revoked delivers nothing', async (t) => {
  const { runtime, server } = await setup(t);
  const slow = await issue(runtime, 'personal');
  const other = await issue(runtime, 'personal');
  const pending = new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = http.request(`${server.base}${IDENTITY_ENDPOINTS.review}`, {
      method: 'POST', headers: { cookie: `${SESSION_COOKIE_NAME}=${LAUNCHER}; ${IDENTITY_COOKIE_NAME}=${slow.token}`, 'content-type': 'application/json' },
    }, (response) => {
      let body = '';
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
    });
    request.on('error', reject);
    request.write('{"operation":');
    setTimeout(async () => {
      const reviewed = await call(server, IDENTITY_ENDPOINTS.review, { identity: other.token, body: { operation: { kind: 'sign-out-everywhere' } } });
      await call(server, IDENTITY_ENDPOINTS.commit, { identity: other.token, body: { operation: { kind: 'sign-out-everywhere' }, operationId: reviewed.body.data.effect.operationId } });
      request.end('{"kind":"sign-out"}}');
    }, 50);
  });
  const result = await pending;
  assert.equal(result.status, 401);
  assert.match(result.body, /ZEROOS-IDENTITY-002/);
  assert.doesNotMatch(result.body, /operationId/);
});

test('a dirty restart is visible over HTTP: held Owner, unknown targets, Personal refused', async (t) => {
  const { dir, runtime, server } = await setup(t);
  await issue(runtime, 'admin');
  const restarted = createIdentityRuntime({ hostEntryAuthority: syntheticHostEntryAuthority, nativeConfirmation: syntheticNativeConfirmation, directory: dir, listenerAudience: 'host-local', lifetimes: LIFE, reviewTtlMs: 60_000 });
  await restarted.open();
  server.swap(restarted);
  await assert.rejects(issue(restarted, 'personal'), /held/);
  const host = await issue(restarted, 'admin');
  const directory = await call(server, IDENTITY_ENDPOINTS.directory, { identity: host.token });
  assert.deepEqual(directory.body.data.holdNotice, { kind: 'unknown-targets' });
  assert.equal(directory.body.data.people[0].hold.kind, 'recovery');
  assert.equal(directory.body.data.people[0].lifecycle, 'active');
});

test('unknown identity paths and methods are refused; the guard still applies', async (t) => {
  const { runtime, server } = await setup(t);
  const { token } = await issue(runtime, 'admin');
  assert.equal((await call(server, '/identity/issue', { identity: token, body: {} })).status, 404, 'there is no issuance route');
  assert.equal((await call(server, '/identity/seed', { identity: token })).status, 404);
  assert.equal((await call(server, IDENTITY_ENDPOINTS.context, { identity: token, method: 'DELETE', headers: { 'content-type': 'application/json' } })).status, 405);
  assert.equal((await call(server, IDENTITY_ENDPOINTS.context, { identity: token, headers: { origin: 'http://127.0.0.1:9999' } })).status, 403);
});

test('Run4 F4 self-revoke is refused with Sign out guidance and leaves the session usable', async (t) => {
  const { runtime, server } = await setup(t);
  const own = await issue(runtime, 'personal');
  const reviewed = await call(server, IDENTITY_ENDPOINTS.review, { identity: own.token, body: { operation: { kind: 'revoke-session', sessionId: own.sessionId } } });
  assert.equal(reviewed.status, 200);
  assert.equal(reviewed.body.data.status, 'unavailable');
  assert.match(reviewed.body.data.reason, /Use Sign out/);
  assert.equal((await call(server, IDENTITY_ENDPOINTS.context, { identity: own.token })).status, 200);
});

// Observe real admission, then hold the HTTP body. No arbitrary sleep orders the race.
async function heldReview(t: test.TestContext, runtime: IdentityRuntime, server: IdentityTestServer, token: string) {
  let admitted!: () => void;
  const admission = new Promise<void>((resolve) => { admitted = resolve; });
  const realAdmit = runtime.admit.bind(runtime);
  const observer = t.mock.method(runtime, 'admit', (presented: string | undefined) => {
    const result = realAdmit(presented);
    if (presented === token && result) admitted();
    return result;
  });
  let request!: http.ClientRequest;
  const response = new Promise<{ status: number; body: string }>((resolve, reject) => {
    request = http.request(`${server.base}${IDENTITY_ENDPOINTS.review}`, { method: 'POST', headers: {
      cookie: `${SESSION_COOKIE_NAME}=${LAUNCHER}; ${IDENTITY_COOKIE_NAME}=${token}`, 'content-type': 'application/json',
    } }, (res) => {
      let body = ''; res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    request.on('error', reject); request.write('{"operation":');
  });
  await admission; observer.mock.restore();
  return { finish: () => request.end('{"kind":"sign-out"}}'), response };
}

for (const action of ['revoke-other', 'sign-out'] as const) {
  test(`Run4 F4 ${action} acknowledges only the operation and fences an unrelated admitted request`, async (t) => {
    const { runtime, server } = await setup(t);
    const actor = await issue(runtime, 'personal');
    const target = action === 'revoke-other' ? await issue(runtime, 'personal') : actor;
    const pending = await heldReview(t, runtime, server, target.token);
    const operation = action === 'revoke-other' ? { kind: 'revoke-session', sessionId: target.sessionId } : { kind: 'sign-out' };
    const reviewed = await call(server, IDENTITY_ENDPOINTS.review, { identity: actor.token, body: { operation } });
    const result = await call(server, IDENTITY_ENDPOINTS.commit, { identity: actor.token, body: { operation, operationId: reviewed.body.data.effect.operationId } });
    pending.finish(); const unrelated = await pending.response;
    assert.deepEqual([result.status, result.body.data.status], [200, 'confirmed']);
    assert.equal(unrelated.status, 401); assert.match(unrelated.body, /ZEROOS-IDENTITY-002/); assert.doesNotMatch(unrelated.body, /operationId/);
    assert.equal((await call(server, IDENTITY_ENDPOINTS.context, { identity: actor.token })).status, action === 'revoke-other' ? 200 : 401);
  });
}

test('Run4 F1 HTTP post-decision revocation fences 401 without undoing the authorized release', async (t) => {
  const { dir, runtime: first, server } = await setup(t);
  await issue(first, 'admin'); // Leave an open generation for the fresh runtime's recovery hold.
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const barrier = new Promise<void>((resolve) => { release = resolve; });
  t.after(() => release());
  let armed = false;
  const runtime = createIdentityRuntime({ hostEntryAuthority: syntheticHostEntryAuthority, nativeConfirmation: syntheticNativeConfirmation, directory: dir, listenerAudience: 'host-local', lifetimes: LIFE, reviewTtlMs: 60_000,
    io: { read: durableIdentityIO.read, async write(root, bytes) {
      if (armed) { armed = false; entered(); await barrier; }
      await durableIdentityIO.write(root, bytes);
    } },
  });
  await runtime.open(); server.swap(runtime);
  const actor = await issue(runtime, 'admin'), other = await issue(runtime, 'admin');
  const operation = { kind: 'review-hold', targetId: 'studio', expectedRevision: runtime.snapshot()!.accounts[0].revision };
  const reviewed = await call(server, IDENTITY_ENDPOINTS.review, { identity: actor.token, body: { operation } });
  armed = true;
  const pending = call(server, IDENTITY_ENDPOINTS.commit, { identity: actor.token, body: { operation, operationId: reviewed.body.data.effect.operationId } });
  await started;
  const revoke = { kind: 'revoke-session', sessionId: actor.sessionId } as const;
  const reviewTicket = runtime.admit(other.token, 'admin')!;
  const rev = runtime.review(reviewTicket, revoke); reviewTicket.release();
  assert.equal(rev.status, 'ready'); assert.ok('effect' in rev);
  const otherTicket = runtime.admit(other.token, 'admin')!;
  const ending = runtime.commit(otherTicket, revoke, rev.effect.operationId);
  release();
  const response = await pending; await ending; otherTicket.release();
  assert.deepEqual([response.status, response.body.code], [401, 'ZEROOS-IDENTITY-002']);
  assert.equal(runtime.snapshot()!.accounts[0].hold, null);
  assert.deepEqual(runtime.snapshot()!.activity.filter((event) => ['hold-released', 'session-revoked'].includes(event.kind)).map((event) => event.kind), ['hold-released', 'session-revoked']);
});

test('Run3 ordinary HTTP: one cookie never unions content/admin, safety remains independent', async t => {
  const { runtime, server } = await setup(t);
  const host = await issue(runtime, 'admin');
  assert.equal((await call(server, '/conversations', { identity: host.token })).status, 200);
  assert.equal((await call(server, '/backup/status', { identity: host.token })).status, 200);
  runtime.revokeAdmin(host.sessionId);
  assert.equal((await call(server, '/backup/status', { identity: host.token })).status, 403);
  assert.equal((await call(server, '/identity/directory', { identity: host.token })).status, 403);
  assert.equal((await call(server, '/conversations', { identity: host.token })).status, 200);
  assert.equal((await call(server, '/conversations')).status, 401, 'launcher alone is not content authority');
  assert.equal((await call(server, '/conversations', { identity: host.token, launcher: null })).status, 401);
  await runtime.applyRestoreHold('synthetic'); const held = await issue(runtime, 'admin');
  assert.equal((await call(server, '/conversations?access=admin', { identity: held.token })).status, 403);
  assert.equal((await call(server, '/backup/status', { identity: held.token })).status, 200);
  assert.equal((await call(server, '/data-root/status', { identity: held.token })).status, 200);
  assert.equal((await call(server, '/lifecycle/stop', { method: 'POST', body: {} })).status, 200);
  assert.equal((await call(server, '/ai-runtime/cancel', { method: 'POST', body: { requestId: 'synthetic' } })).status, 200);
  assert.equal((await call(server, '/health')).status, 200);
  assert.equal((await call(server, '/lifecycle/stop', { identity: held.token })).status, 403, 'wrong method is content, not safety');
  assert.equal((await call(server, '/new-route', { identity: held.token })).status, 403);
});

// rb3-r5 ruling 16: the Run3 remote-listener issueSession test was deleted; issueSession is removed. Registered phone sessions on the private listener are covered in privateListener/registeredAdmission tests.

for (const streaming of [false, true]) {
  test(`Run3 ordinary delivery ${streaming ? 'stream' : 'buffer'} fences revocation without recalling sent bytes`, async t => {
    const { runtime } = await setup(t); const session = await issue(runtime, 'admin');
    let entered!: () => void, release!: () => void;
    const reached = new Promise<void>(r => { entered = r; }), wait = new Promise<void>(r => { release = r; });
    t.after(() => release());
    const server = await startIdentityServer({ runtime, launcherSecret: LAUNCHER,
      ordinary: async ({ res }) => {
        if (streaming) res.write('already-delivered-synthetic');
        entered(); await wait;
        res.end('WITHHELD-SYNTHETIC-CONTENT');
      },
    }); t.after(() => server.close());
    const received = new Promise<string>((resolve, reject) => {
      const req = http.get(`${server.base}/conversations`, { headers: { cookie: `${SESSION_COOKIE_NAME}=${LAUNCHER}; ${IDENTITY_COOKIE_NAME}=${session.token}` } }, res => {
        let bytes = ''; res.on('data', chunk => { bytes += String(chunk); });
        res.on('aborted', () => resolve(bytes)); res.on('end', () => resolve(bytes)); res.on('error', () => resolve(bytes));
      });
      req.on('error', error => { if ((error as NodeJS.ErrnoException).code === 'ECONNRESET') resolve(''); else reject(error); });
    });
    await reached; runtime.suspendHost(); release();
    const bytes = await received;
    assert.doesNotMatch(bytes, /WITHHELD/);
    assert.equal(bytes, streaming ? 'already-delivered-synthetic' : '');
    assert.equal(await runtime.close({ timeoutMs: 1000 }), 'clean', 'response close releases the delivery ticket');
  });
}


test('identity commit disconnect aborts its pending native confirmation',{timeout:10000},async t=>{
 const {runtime,server}=await setup(t);const actor=await issue(runtime,'admin');
 let entered!:()=>void;const started=new Promise<void>(r=>{entered=r;});
 let observed:AbortSignal|undefined;let finish!:()=>void;
 const blocked=new Promise<void>(r=>{finish=r;});t.after(finish);
 // This route-level probe isolates request lifetime; the native owner has separate real-peer tests.
 t.mock.method(runtime,'commit',async(_ticket:unknown,_operation:unknown,_id:unknown,signal?:AbortSignal)=>{
  observed=signal;entered();await blocked;return {status:'refused',reason:'synthetic denial'};
 });
 const request=http.request(server.base+IDENTITY_ENDPOINTS.commit,{method:'POST',headers:{cookie:`${SESSION_COOKIE_NAME}=${LAUNCHER}; ${IDENTITY_COOKIE_NAME}=${actor.token}`,'content-type':'application/json'}});
 request.on('error',()=>{});request.end(JSON.stringify({operation:{kind:'sign-out'},operationId:'synthetic'}));
 await started;request.destroy();
 for(let i=0;i<50&&!observed?.aborted;i++)await new Promise(r=>setTimeout(r,2));
 finish();assert.ok(observed?.aborted,'Identity commit must receive the disconnected request signal');
});


test('cross-account revoke disconnect clears real HostEntry prompt without ending target',{timeout:10000},async t=>{
 const {HostEntry}=await import('./hostEntry.js');const {PassThrough}=await import('node:stream');const {randomBytes}=await import('node:crypto');
 const dir=await mkdtemp(join(tmpdir(),'revoke-disconnect-'));t.after(()=>rm(dir,{recursive:true,force:true}));await initializeIdentityStore(dir);
 const host=new HostEntry({storeId:()=>runtime.snapshot()!.storeId,epoch:()=>runtime.hostEntryEpoch(),onLoss:()=>runtime.endHostAdmin()});t.after(()=>host.close());
 const runtime=createIdentityRuntime({hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:host,directory:dir,listenerAudience:'host-local',lifetimes:LIFE,reviewTtlMs:60000});await runtime.open();
 const pipe=new PassThrough(),key=randomBytes(32).toString('base64url');host.attach(pipe);pipe.write(JSON.stringify({v:1,key})+'\n');const headers={'x-zeroos-host-key':key};
 const actor=await issue(runtime,'admin'),target=await issue(runtime,'personal');
 // Synthetic cross-account target only: P4 remote issuance is deliberately not enabled.
 const row=(runtime as any).byId.get(target.sessionId);const other='person_'+'e'.repeat(32);(runtime as any).store.accounts.push({id:other,template:'User',displayName:'Synthetic',lifecycle:'active',reason:null,hold:null,revision:1}); // rb3-r5 (Ruling 16): an in-memory registered person replaces the removed second Owner
 row.account=other;row.principal=other;
 const server=await startIdentityServer({runtime,launcherSecret:LAUNCHER});t.after(()=>server.close());
 const operation={kind:'revoke-session',sessionId:target.sessionId};
 const review=await call(server,IDENTITY_ENDPOINTS.review,{identity:actor.token,body:{operation}});assert.equal(review.body.data.status,'ready');
 const request=http.request(server.base+IDENTITY_ENDPOINTS.commit,{method:'POST',headers:{cookie:`${SESSION_COOKIE_NAME}=${LAUNCHER}; ${IDENTITY_COOKIE_NAME}=${actor.token}`,'content-type':'application/json'}});request.on('error',()=>{});
 request.end(JSON.stringify({operation,operationId:review.body.data.effect.operationId}));
 let prompt:ReturnType<typeof host.poll>=null;
 for(let i=0;i<100&&!prompt;i++){prompt=host.poll(headers);if(!prompt)await new Promise(r=>setTimeout(r,2));}
 assert.equal(prompt?.kind,'identity.revoke-session');request.destroy();
 for(let i=0;i<100&&host.poll(headers);i++)await new Promise(r=>setTimeout(r,2));
 assert.equal(host.poll(headers),null);assert.equal(row.state,'active');
 assert.equal(host.respond(headers,{id:prompt!.id,digest:prompt!.digest,decision:'approve-fresh'}),false);
});
