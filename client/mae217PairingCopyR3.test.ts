// MAE-217 r3: Design Reviewer copy ruling. ZER0 pairing and recovery copy must not say "Mac" (or "device"/"Owner").
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PAIRING_REFUSAL_COPY,pairingRefusalText,PairingRefusal} from '../src/lib/zeroos/browserProof.js';
const src=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const FORBIDDEN=/\bMac\b|\bdevice\b|\bOwner\b/;

test('MAE-217 r3: every ZER0 pairing refusal text, including the Pair ZER0 window message, has no Mac, device or Owner',()=>{
 for(const [reason,text] of Object.entries(PAIRING_REFUSAL_COPY))assert.doesNotMatch(text,FORBIDDEN,reason);
 const reasons=['pairing-window','old-key','key-unknown','pairing-ended','pairings-full','not-saved','not-approved','expired','authentication','unavailable','unconfirmed'] as const;
 for(const reason of reasons)assert.doesNotMatch(pairingRefusalText(new PairingRefusal('x',reason)),FORBIDDEN,reason);
 assert.match(pairingRefusalText(new PairingRefusal('x','pairing-window')),/^Pairing is open only while the Admin session is unlocked in zeroOS\. Unlock it in zeroOS, then Reconnect right away\./);
 assert.match(PAIRING_REFUSAL_COPY['old-key'],/press Retry/);
});

test('MAE-217 r3: ZER0 pairing headings, the Set up new pairing action and companion pairing alerts have no Mac, device or Owner',()=>{
 const bp=src('src/lib/zeroos/browserProof.ts');
 const heading=bp.match(/heading\.textContent=([^;]+);/);assert.ok(heading);assert.doesNotMatch(heading![1],FORBIDDEN);
 for(const m of bp.matchAll(/message='([^']*Disconnect all browsers[^']*)'/g))assert.doesNotMatch(m[1],FORBIDDEN,m[1]);
 const wh=src('native/zer0/WindowHost.swift');
 const recovery=wh.slice(wh.indexOf('func setUpNewPairing(){'),wh.indexOf('private func performClearClientPairing(){'));
 assert.match(recovery,/zer0:authorize-pairing/);
 assert.doesNotMatch(recovery,/performClearClientPairing|pairingKey\.clear|replaces ZER0|\bMac\b|\bdevice\b|\bOwner\b/);
 for(const m of wh.matchAll(/notice\.informativeText=([^\n]*?)notice\.runModal/g))if(/pairing/i.test(m[1]))assert.doesNotMatch(m[1],/\bMac\b|\bdevice\b/,m[1].slice(0,60));
 const clear=wh.match(/alert\.messageText="Clear this ZER0 client pairing\?";alert\.informativeText="([^"]*)"/);assert.ok(clear);assert.doesNotMatch(clear![1],/\bMac\b|\bdevice\b/);
 const hec=src('native/zeroos/HostEntryClient.swift');
 for(const name of ['unlockReason','freshReason','pairReason','replacePairReason','deniedUnlockText','deniedConfirmText','replacementUnfinishedText']){
  const m=hec.match(new RegExp('static let '+name+'="([^"]*)"'));assert.ok(m,name);assert.doesNotMatch(m![1],FORBIDDEN,name);
 }
 const prompt=hec.match(/alert\.informativeText=("Only continue if you requested a new pairing[^\n]*)/);
 assert.ok(prompt);assert.doesNotMatch(prompt[1],FORBIDDEN);assert.match(prompt[1],/pair\.code/);
 for(const m of hec.matchAll(/pairingStatus=(".*"|next)/g))assert.doesNotMatch(m[1],/\bMac\b|\bdevice\b/,m[1].slice(0,60));
 for(const m of hec.matchAll(/"(Then unlock[^"]*)"/g))assert.doesNotMatch(m[1],FORBIDDEN,m[1]);
 const cd=src('native/zer0/ConnectionDiagnostics.swift');
 const d=cd.match(/title:"ZER0 connection unverified",detail:"([^"]*)"/);assert.ok(d);assert.doesNotMatch(d![1],FORBIDDEN);
});

test('a denied administrator unlock names Open zeroOS, and comparison belongs only to explicit ZER0 reauthorization',()=>{
 const hec=src('native/zeroos/HostEntryClient.swift');
 const denied=hec.match(/static let deniedUnlockText="([^"]*)"/)?.[1]??'';
 assert.match(denied,/Open zeroOS/);
 assert.doesNotMatch(denied,/pair|reconnect|retry|compare|code/i);
 assert.doesNotMatch(hec,/Compare code .*with the client/);
 const compare=hec.indexOf('if pair.reauthorize && pairConfirmation == nil');
 const after=hec.indexOf('let reason=pair.binding.ceiling',compare);
 assert.ok(compare>=0&&after>compare);
 assert.match(hec.slice(compare,after),/alert\.informativeText=.*pair\.code/);
 assert.equal(hec.match(/pair\.code\b/g)?.length,1);
});
