// 4a (the lead's call (AppArchitect) 10:15 CET): the controller's 25 s auto-renew (HostEntryClient.swift
// keepContentPairingOpen -> POST /identity/host/pair-content -> HostEntry.openContentPairing) must not delete
// a content pair ZER0 is still proving against, while expiry, cancel and the content cap stay fail-closed.
// Drives the REAL server/hostEntry.ts HostEntry; no mocks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {browserRegistrationMessage} from '../shared/contracts/identityProof.js';
import {HostEntry} from './hostEntry.js';

function setup(){
  let now=1800000000000;
  const host=new HostEntry({storeId:()=>'11111111-1111-4111-8111-111111111111',now:()=>now,epoch:()=>1,onLoss:()=>{}});
  const pipe=new PassThrough();host.attach(pipe);
  const key=randomBytes(32).toString('base64url');pipe.write(JSON.stringify({v:1,key})+'\n');
  const headers={'x-zeroos-host-key':key};
  const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});const j=pair.publicKey.export({format:'jwk'});
  const browserKey=Buffer.concat([Buffer.from([4]),Buffer.from(j.x!,'base64url'),Buffer.from(j.y!,'base64url')]).toString('base64url');
  // Same body ZER0's browserProof.registerPrepared posts to /identity/entry/complete and /identity/entry/cancel.
  const complete=(entry:string)=>({description:'ZER0 content',entry,browserKey,signature:sign('sha256',Buffer.from(browserRegistrationMessage(entry,browserKey)),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')});
  const renew=()=>{const i=host.openContentPairing(headers);assert.ok(i,'renew opens a window');return i;};
  return {host,headers,complete,renew,tick:(n:number)=>{now+=n;}};
}

test('4a renew: a ZER0 proof started before the renew completes after it (pending and approved)',async()=>{
  const f=setup();try{
    const intent=f.renew();
    const prepared=f.host.prepareContentReservation()!;assert.equal(prepared.pairable,true);
    const input=f.complete(prepared.reservation);
    assert.equal(f.host.beginPair(input,'content')?.status,'pending');
    f.tick(25000);f.renew(); // auto-renew while the request is pending
    const p=f.host.poll(f.headers)!;assert.ok(p&&'intent' in p&&p.intent===intent.nonce,'pending pair survives the renew with its original intent');
    assert.equal(f.host.beginPair(input,'content')?.status,'pending','ZER0 poll still pending after renew');
    assert.ok(f.host.respond(f.headers,{id:p.id,digest:p.digest,decision:'approve-fresh'}));
    f.renew(); // the controller loop renews right after the approval (contentIntent cleared)
    assert.equal(f.host.beginPair(input,'content')?.status,'approved','approved pair survives the renew');
    const proof=await f.host.authorize(input);assert.ok(proof&&proof.admin===false&&proof.valid(),'content session can be issued');
    assert.equal(await f.host.authorize(input),null,'single use');
  }finally{f.host.close();}
});

test('4a renew: unclaimed reservations are dropped unless made under the immediately previous, still-live intent',()=>{
  const f=setup();try{
    // No intent at all (reserved before any Pair ZER0 window): dropped, as before.
    const bare=f.host.prepareContentReservation()!;assert.equal(bare.pairable,false);
    const a=f.renew();
    assert.equal(f.host.beginPair(f.complete(bare.reservation),'content'),null,'intent-less reservation dropped');
    // Reserved under intent A; renew to B keeps it (A is the immediately previous, still live).
    const underA=f.host.prepareContentReservation()!;assert.equal(underA.intent,a.nonce);
    const stale=f.host.prepareContentReservation()!;
    f.tick(25000);const b=f.renew();assert.notEqual(b.nonce,a.nonce);
    assert.equal(f.host.beginPair(f.complete(underA.reservation),'content')?.status,'pending','previous-intent reservation survives one renew');
    const p=f.host.poll(f.headers)!;assert.ok(p&&'intent' in p&&p.intent===a.nonce,'pair carries the previous nonce, not extended or rewritten');
    // A second renew (B -> C) drops a still-unclaimed reservation made under A: only one previous intent counts.
    f.tick(1000);f.renew();
    assert.equal(f.host.beginPair(f.complete(stale.reservation),'content'),null,'two-renews-old reservation dropped');
    // Previous intent already expired at renew time: its unclaimed reservation is dropped.
    const g=setup();try{
      g.renew();g.tick(59000);const late=g.host.prepareContentReservation()!;assert.equal(late.pairable,true);
      g.tick(1001);g.renew();
      assert.equal(g.host.beginPair(g.complete(late.reservation),'content'),null,'expired previous intent keeps nothing');
    }finally{g.host.close();}
  }finally{f.host.close();}
});

test('4a renew: an expired claimed entry is still refused; a renew never extends it',async()=>{
  const f=setup();try{
    f.renew();const prepared=f.host.prepareContentReservation()!;const input=f.complete(prepared.reservation);
    assert.ok(f.host.beginPair(input,'content'));
    f.tick(30000);f.renew();f.tick(30000);f.renew(); // expiry is reservation time + 60 s
    assert.equal(f.host.poll(f.headers),null);
    assert.equal(f.host.beginPair(input,'content'),null);
    assert.equal(await f.host.authorize(input),null);
    // Approved but expired before ZER0 completes: still refused.
    const second=f.host.prepareContentReservation()!;const late=f.complete(second.reservation);
    assert.ok(f.host.beginPair(late,'content'));const p=f.host.poll(f.headers)!;
    assert.ok(f.host.respond(f.headers,{id:p.id,digest:p.digest,decision:'approve-fresh'}));
    f.renew();f.tick(60000);f.renew();
    assert.equal(f.host.beginPair(late,'content'),null);assert.equal(await f.host.authorize(late),null);
  }finally{f.host.close();}
});

test('4a renew: cancel still ends a kept pair, and deny still deletes it',async()=>{
  const f=setup();try{
    f.renew();const a=f.complete(f.host.prepareContentReservation()!.reservation);
    assert.ok(f.host.beginPair(a,'content'));f.renew();
    assert.equal(f.host.cancelClaim(a),true);
    assert.equal(f.host.poll(f.headers),null);assert.equal(f.host.beginPair(a,'content'),null);assert.equal(await f.host.authorize(a),null);
    const b=f.complete(f.host.prepareContentReservation()!.reservation);
    assert.ok(f.host.beginPair(b,'content'));f.renew();const p=f.host.poll(f.headers)!;
    assert.ok(f.host.respond(f.headers,{id:p.id,digest:p.digest,decision:'deny'}));
    f.renew();assert.equal(f.host.beginPair(b,'content'),null);
  }finally{f.host.close();}
});

test('4a renew: kept pairs stay inside the content cap; no growth across renews',()=>{
  const f=setup();try{
    f.renew();let claimed=0;
    for(let i=0;i<32;i++){const r=f.host.prepareContentReservation();if(!r)break;assert.ok(f.host.beginPair(f.complete(r.reservation),'content'));claimed++;f.renew();}
    assert.equal(claimed,16,'content cap');
    for(let i=0;i<5;i++){f.renew();assert.equal(f.host.prepareContentReservation(),null,'cap still full after renew');}
    f.tick(60000);f.renew();assert.ok(f.host.prepareContentReservation(),'expired kept pairs are pruned');
  }finally{f.host.close();}
});
