import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { registeredAdmissionFixture } from './registeredAdmission.fixture.js';
import { readJson } from './identity.fixture.js';
import { createIdentityRouteHandler } from './routes/identity.js';
import { HOST_USERS_ACCESS_ENDPOINT } from '../shared/contracts/hostUsersAccess.js';

test('targeted Add device recovers the existing person but never upgrades a previously ordinary invitation', async t => {
  const f = await registeredAdmissionFixture(t);
  const [target, other] = f.accounts;
  const browser = f.client(target.id);
  const route = createIdentityRouteHandler(f.identity, f.binding);
  const targetRevision = () => {
    const row = f.identity.hostUsersView(f.admin, f.binding).people.find(person => person.id === target.id)!;
    return { targetId: row.id, accountRevision: row.accountRevision, remoteRevision: row.remoteRevision };
  };
  const addDevice = async (token: string) => {
    const body = { action: 'invite', ...targetRevision() };
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST', headers: { origin: 'http://127.0.0.1:8080', cookie: 'zeroos_identity=' + token },
    }) as IncomingMessage;
    const res = Object.assign(new EventEmitter(), { writableFinished: false, destroyed: false }) as ServerResponse;
    let status = 0;
    let result: { error?: { message: string }; data?: { invitation?: { secret: string; code: string } } } = {};
    await route({ req, res, url: new URL(HOST_USERS_ACCESS_ENDPOINT, 'http://127.0.0.1:8787'), readJson,
      sendJson: (_res, s, value) => { status = s; result = value as typeof result; } });
    return { status, body: result };
  };
  for (let slot = 0; slot < 15; slot++) {
    const device = f.client(target.id);
    await device.enroll();
    await f.identity.hostManage(f.admin, { action: 'revoke-device', ...targetRevision(), credentialId: device.auth.id }, f.binding);
  }
  const open = (await addDevice(f.host.token)).body.data?.invitation;
  assert.ok(open?.secret && open.code, 'one slot remains; the Admin can issue a same-person invite');
  await browser.enroll();
  await browser.login();
  assert.equal(browser.envelope().credentials.length, 16);
  assert.equal(browser.envelope().credentials.filter(key => key.state === 'revoked').length, 15);
  const before = f.identity.snapshot();

  await t.test('Admin gets the specific reason; non-admins cannot see it', async () => {
    const unauthorized = await addDevice('missing');
    assert.equal(unauthorized.status, 401);
    assert.doesNotMatch(JSON.stringify(unauthorized.body), /16|capacity/i);
    await assert.rejects(f.identity.prepareRemoteInvitation(f.admin, undefined, target.id), /16.*passkey/i);
  });

  await t.test('anonymous secret and code claims disclose no account details and the old invite stays prepared', async () => {
    const begin = (invitation: string) => browser.request('POST', '/enroll/begin', { invitation, browserKey: browser.browserKey }, false);
    const invalid = await begin('0000-abcd');
    assert.equal(invalid.status, 403);
    for (const key of [open.secret, open.code]) {
      const denied = await begin(key);
      assert.equal(denied.status, invalid.status);
      assert.equal(denied.text, invalid.text);
    }
    assert.deepEqual(f.identity.snapshot(), before);
  });

  await t.test('signed existing access and an unrelated person’s enrollment still work', async () => {
    assert.equal((await browser.request('GET', '/context')).status, 200);
    await f.client(other.id).enroll();
    await f.identity.hostManage(f.admin, { action: 'revoke-device', ...targetRevision(), credentialId: browser.auth.id }, f.binding);
    assert.equal(browser.envelope().credentials.filter(key => key.state === 'revoked').length, 16);
    assert.equal((await browser.request('GET', '/context')).status, 401);
    const existing = structuredClone(browser.envelope().credentials);
    const issue = await addDevice(f.host.token);
    assert.equal(issue.status, 200, 'the Mac can recover this existing person after all keys are revoked');
    const replacement = f.client(target.id);
    const begin = await replacement.request('POST', '/enroll/begin', {invitation: issue.body.data!.invitation!.secret, browserKey: replacement.browserKey}, false);
    assert.equal(begin.status, 200);
    const challenge = begin.value.data;
    const finish = await replacement.request('POST', '/enroll/finish', {id:challenge.id,response:replacement.auth.bind(challenge).registration(challenge.challenge)}, false);
    assert.equal(finish.status, 200);
    const {id:credentialId,readBack} = finish.value.data;
    await assert.rejects(f.identity.approveRemoteCredential(f.admin, credentialId, readBack, undefined, target.id));
    await f.identity.hostManage(f.admin,{action:'approve',...targetRevision(),credentialId,readBack},f.binding);
    await replacement.login();
    assert.deepEqual(replacement.envelope().credentials.slice(0,16), existing);
    assert.equal((await replacement.request('GET','/context')).status,200);
    assert.equal((await browser.request('POST','/login/begin',{credentialId:browser.auth.id,browserKey:browser.browserKey},false)).status,403);
  });
});

test('last-slot enrollment is single-use, expires, and never consumes a competing invitation', async t => {
  let now = Date.now();
  const f = await registeredAdmissionFixture(t, undefined, {now: () => now}, ['Synthetic account']);
  const account = f.accounts[0].id;
  const existing = f.client(account);
  await existing.enroll();
  for (let i = 1; i < 15; i++) await f.client(account).enroll();
  await existing.login();
  const targetRevision = () => {
    const row = f.identity.hostUsersView(f.admin, f.binding).people.find(p => p.id === account)!;
    return { targetId: account, accountRevision: row.accountRevision, remoteRevision: row.remoteRevision };
  };
  const issue = async () => {
    const result = await f.identity.hostManage(f.admin, {action: 'invite', ...targetRevision()}, f.binding);
    assert.ok(result.invitation);
    return result.invitation;
  };
  const invites = [await issue(), await issue(), await issue(), await issue(), await issue()];
  const devices = invites.map(() => f.client(account));
  const begin = (i: number, invitation = invites[i].secret) => devices[i].request('POST', '/enroll/begin', {invitation, browserKey: devices[i].browserKey}, false);
  const finish = (i: number, challenge: {id:string;challenge:string;userHandle:string}, valid = true) =>
    devices[i].request('POST', '/enroll/finish', {id: challenge.id, response: devices[i].auth.bind(challenge).registration(valid ? challenge.challenge : 'wrong-challenge')}, false);
  const state = (i: number) => devices[i].envelope().invitations.find(inv => inv.id === invites[i].id)!.state;

  const simultaneous = await Promise.all([begin(0), begin(1)]);
  const winner = simultaneous.findIndex(result => result.status === 200);
  assert.ok(winner >= 0);
  const loser = 1 - winner;
  assert.equal(simultaneous[loser].status, 403);
  assert.equal(simultaneous[loser].text, (await begin(loser, '0000-abcd')).text);
  assert.equal(state(loser), 'prepared');
  await assert.rejects(issue(), /already being created/i);
  assert.equal((await finish(winner, simultaneous[winner].value.data, false)).status, 403);
  const claimed = await begin(loser);
  assert.equal(claimed.status, 200, 'a failed WebAuthn response released its slot');
  assert.equal((await finish(winner, simultaneous[winner].value.data)).status, 403, 'the failed challenge cannot be replayed');

  now += 120_001;
  const afterExpiry = await begin(2);
  assert.equal(afterExpiry.status, 200, 'the expired challenge did not retain the slot');
  assert.equal((await finish(loser, claimed.value.data)).status, 403);
  await f.identity.hostManage(f.admin, {action: 'cancel', ...targetRevision(), invitationId: invites[2].id}, f.binding);
  const afterCancel = await begin(3);
  assert.equal(afterCancel.status, 200, 'canceling the claimed invite released the slot');
  assert.equal((await finish(2, afterExpiry.value.data)).status, 403);
  assert.equal((await begin(4)).status, 403);
  assert.equal(state(4), 'prepared');

  await f.restart();
  assert.equal((await finish(3, afterCancel.value.data)).status, 403, 'a prior run cannot finish its outstanding claim');
  assert.equal(existing.envelope().credentials.length, 15);
  assert.equal((await existing.request('GET', '/context')).status, 401, 'the old session did not survive a restart');
  now = Date.now();
  await existing.login();
  assert.equal((await existing.request('GET', '/context')).status, 200, 'an existing passkey can sign back in');

  const host = await f.identity.issueHostSession({description:'native fixture'});
  const admin = f.identity.admit(host.token, 'admin')!;
  try {
    const fresh = await f.identity.prepareRemoteInvitation(admin, undefined, account);
    const final = await begin(4, fresh.secret);
    assert.equal(final.status, 200);
    const submitted = await Promise.all([finish(4, final.value.data), finish(4, final.value.data)]);
    assert.deepEqual(submitted.map(r => r.status).sort(), [200, 403]);
    assert.equal(existing.envelope().credentials.length, 16, 'duplicate finishes assigned the last slot once');
    assert.equal(state(4), 'prepared', 'restart did not spend the refused invite');
  } finally { admin.release(); }
});

test('one active enrollment per person keeps another invitation usable even below the cap', async t => {
  const f = await registeredAdmissionFixture(t);
  const account = f.accounts[0].id;
  const first = f.client(account), second = f.client(account);
  const invite1 = await f.identity.prepareRemoteInvitation(f.admin, undefined, account);
  const invite2 = await f.identity.prepareRemoteInvitation(f.admin, undefined, account);
  const enroll = (client: typeof first, invite: typeof invite1) => client.request('POST', '/enroll/begin', {invitation: invite.secret, browserKey: client.browserKey}, false);
  const begun = await enroll(first, invite1);
  assert.equal(begun.status, 200);
  const competing = await enroll(second, invite2);
  assert.equal(competing.status, 403);
  assert.equal(first.envelope().invitations.find(inv => inv.id === invite2.id)!.state, 'prepared');
  await f.client(f.accounts[1].id).enroll();
  const challenge = begun.value.data;
  const finish = await first.request('POST', '/enroll/finish', {id: challenge.id, response: first.auth.bind(challenge).registration(challenge.challenge)}, false);
  assert.equal(finish.status, 200);
  assert.equal((await enroll(second, invite2)).status, 200);
});

test('only a fresh Mac recovery can reuse active capacity; declines, expiry and a failed proof preserve the original devices', async t => {
  const {requiresFreshAuthentication} = await import('./hostEntry.js');
  const {parseRemoteIdentity, MAX_RETAINED_PASSKEYS} = await import('./identityRemoteStore.js');
  const {randomBytes} = await import('node:crypto');
  const fs = await import('node:fs/promises');
  let now = Date.now(), rejectRecovery = false;
  t.mock.method(Date,'now',()=>now); // Keep browser proofs and server expiry on the same synthetic clock.
  const effects: string[] = [];
  const f = await registeredAdmissionFixture(t, undefined, {now:()=>now, nativeConfirmation:{
    confirm:async()=>({valid:()=>true}), confirmEffect:async({effect})=>{
      effects.push(effect.target);
      if(effect.target.endsWith(': recover passkey')) {
        assert.equal(requiresFreshAuthentication(effect), true);
        if(rejectRecovery)return null;
      }
      return {valid:()=>true};
    }
  }}, ['Established person']);
  const account = f.accounts[0].id;
  let admin = f.admin;
  const target = () => {
    const person = f.identity.hostUsersView(admin, f.binding).people.find(p=>p.id===account)!;
    return {targetId:account, accountRevision:person.accountRevision, remoteRevision:person.remoteRevision};
  };
  const invoke = (action:string, fields:Record<string,unknown>={}) => f.identity.hostManage(admin, {action,...target(),...fields},f.binding);
  const issue = async () => {
    const {invitation} = await invoke('invite');
    assert.ok(invitation);
    return invitation;
  };
  const devices = Array.from({length:16},()=>f.client(account));
  for(const device of devices)await device.enroll();
  const surviving = devices[0], revoked = devices[1];
  await surviving.login();
  await assert.rejects(issue,/16.*passkey/i);
  assert.equal(surviving.envelope().version,1);
  await invoke('revoke-device',{credentialId:revoked.auth.id});
  const original = surviving.envelope().credentials;
  const replacement = f.client(account);
  const begin = (invitation:string) => replacement.request('POST','/enroll/begin',{invitation,browserKey:replacement.browserKey},false);
  async function pending() {
    const invitation=await issue();
    const start=await begin(invitation.code!);
    assert.equal(start.status,200);
    const challenge=start.value.data;
    const result=await replacement.request('POST','/enroll/finish',{id:challenge.id,response:replacement.auth.bind(challenge).registration(challenge.challenge)},false);
    assert.equal(result.status,200);
    return result.value.data;
  }
  rejectRecovery=true;
  await assert.rejects(issue);
  assert.equal(surviving.envelope().version,1,'denied confirmation cannot upgrade the reader');
  rejectRecovery=false;
  const cancelled=await issue();
  await assert.rejects(issue,/replacement.*progress/);
  await invoke('cancel',{invitationId:cancelled.id});
  assert.equal((await begin(cancelled.secret)).status,403);
  const expired=await issue();
  now+=5*60_000+1;
  assert.equal((await begin(expired.secret)).status,403);
  const badProof=await issue();
  const start=await begin(badProof.secret),challenge=start.value.data;
  assert.equal(start.status,200);
  assert.equal((await replacement.request('POST','/enroll/finish',{id:challenge.id,response:replacement.auth.bind(challenge).registration('wrong')},false)).status,403);
  assert.deepEqual(surviving.envelope().credentials,original);

  const first=await pending();
  await assert.rejects(issue,/replacement.*progress/);
  await assert.rejects(invoke('approve',{credentialId:first.id,readBack:'wrong'}));
  await invoke('decline',{credentialId:first.id});
  assert.equal(surviving.envelope().credentials.at(-1)?.state,'revoked');
  const replay=await issue(), replayStart=await begin(replay.secret),replayChallenge=replayStart.value.data;
  assert.equal((await replacement.request('POST','/enroll/finish',{id:replayChallenge.id,response:replacement.auth.bind(replayChallenge).registration(replayChallenge.challenge)},false)).status,403,'declined ID cannot be reused for the same or a different invitation');
  const other=f.client(account), offer=await issue();
  const allowed=await other.request('POST','/enroll/begin',{invitation:offer.secret,browserKey:other.browserKey},false);
  const live=allowed.value.data, finish=await other.request('POST','/enroll/finish',{id:live.id,response:other.auth.bind(live).registration(live.challenge)},false);
  assert.equal(finish.status,200);
  const stale={...target(),remoteRevision:target().remoteRevision-1};
  const approved={credentialId:finish.value.data.id,readBack:finish.value.data.readBack};
  await assert.rejects(f.identity.hostManage(admin,{action:'approve',...stale,...approved},f.binding));
  await invoke('approve',approved);
  assert.equal(requiresFreshAuthentication({kind:'identity.remote',target:effects.at(-1)!}),true);
  assert.deepEqual(surviving.envelope().credentials.slice(0,16),original);
  await other.login();
  assert.equal((await surviving.request('GET','/context')).status,200);
  assert.equal((await revoked.request('POST','/login/begin',{credentialId:revoked.auth.id,browserKey:revoked.browserKey},false)).status,403);

  const full=structuredClone(surviving.envelope()), retired=full.credentials.find(c=>c.state==='revoked')!;
  assert.equal(retired.kind,undefined);if(retired.kind==='device-key-v1')throw Error('fixture requires a passkey');
  while(full.credentials.length<MAX_RETAINED_PASSKEYS)full.credentials.push({...retired,id:randomBytes(24).toString('base64url'),userHandle:randomBytes(32).toString('base64url')});
  assert.equal(parseRemoteIdentity(full).credentials.length,64);
  assert.throws(()=>parseRemoteIdentity({...full,credentials:[...full.credentials,retired]}));
  const damaged=structuredClone(full);
  damaged.invitations.find(i=>i.policy==='host-recovery-v1')!.retiredCredentialDigest='f'.repeat(64);
  assert.throws(()=>parseRemoteIdentity(damaged));
  assert.throws(()=>parseRemoteIdentity({...full,version:2}));
  assert.throws(()=>parseRemoteIdentity({...full,credentials:full.credentials.map(c=>({...c,state:'active'}))}));
  // Seed a valid exhausted synthetic bank only while the fixture is cleanly stopped.
  await f.restart(async file=>{
    const store=JSON.parse(await fs.readFile(file,'utf8'));
    store.accounts.find((p:{id:string})=>p.id===account).remote=full;
    await fs.writeFile(file,JSON.stringify(store)+'\n');
  });
  const host=await f.identity.issueHostSession({description:'synthetic Mac'});
  admin=f.identity.admit(host.token,'admin')!;
  try {
    await assert.rejects(issue,/recovery history is full/);
    assert.deepEqual(surviving.envelope().credentials,full.credentials);
  } finally {admin.release();}
});
