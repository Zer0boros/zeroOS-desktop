/** 69169 C2: Users & Access wording and invite defaults. Synthetic rows and rendered markup only; no network or storage. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DEFAULT_FEATURES,FEATURE_KEYS,toBoardPerson} from '../src/lib/zeroos/usersAccessClient';
import {DEFAULT_FEATURES as SERVER_BASELINE} from '../shared/contracts/personalManagement';
import {invitationOutcome} from '../src/lib/zeroos/hostPhoneInvitation';
import {PhoneInvitationQr} from '../src/components/zeroos/users-access/PhoneInvitationQr';
import type {ManagedPerson} from '../shared/contracts/personalManagement';

const vector=JSON.parse(readFileSync(new URL('../shared/contracts/p3Codec.vectors.json',import.meta.url),'utf8')).invitation;
const FORBIDDEN=/\bMac\b|iPhone|\bdevice|passkey|Supervisor/;
const row=(features:unknown):ManagedPerson=>({id:'person_'+'a'.repeat(32),name:'Casey',accountRevision:1,remoteRevision:1,status:'active',signedIn:false,features} as never);

test('C2 invite default: Chat, Projects, Library, Memory and Imagine on, BioVault off; the same as the server baseline',()=>{
 assert.deepEqual({...DEFAULT_FEATURES},{chat:true,projects:true,library:true,memory:true,imagine:true,biovault:false});
 for(const k of FEATURE_KEYS)assert.equal(DEFAULT_FEATURES[k],SERVER_BASELINE[k],k);
 assert.ok(Object.isFrozen(DEFAULT_FEATURES));
});

test('C2 an explicit false from the host is kept (imagine:false); only missing keys fall back for display',()=>{
 assert.equal(toBoardPerson(row({chat:true,projects:true,library:true,memory:true,imagine:false,biovault:false})).features.imagine,false);
 assert.deepEqual(toBoardPerson(row({imagine:false,biovault:true})).features,{chat:true,projects:true,library:true,memory:true,imagine:false,biovault:true});
 assert.deepEqual(toBoardPerson(row({imagine:'yes',memory:0})).features,DEFAULT_FEATURES,'non-booleans never count as an answer');
 assert.equal(toBoardPerson(row(undefined)).features.biovault,false);
});

test('C2 wording: "User" and "Super", the phone-app invitation is the primary action, one-scan-or-copy QR copy',()=>{
 const board=readFileSync(new URL('../src/components/zeroos/users-access/UsersAccessBoard.tsx',import.meta.url),'utf8');
 const invite=readFileSync(new URL('../src/components/zeroos/users-access/NewPhoneInvitation.tsx',import.meta.url),'utf8');
 assert.match(board,/person\.super\?'Super':'User'/);assert.doesNotMatch(board,/Personal user/);
 assert.match(invite,/className="ua-btn primary" data-ua-primary-invite[^>]*>.*Invite to phone app<\/button>/);
 assert.doesNotMatch(board,/className="ua-btn primary" onClick=\{\(\)=>c\.askInvite\(\)\} disabled=\{!s\.data\}>/,'the page-head "Invite someone" is no longer the primary action');
 assert.match(invite,/Only the Admin can make someone Super\./);
 assert.match(invite,/Scan the code once, or copy or share the invitation and send the passphrase separately\./);
 for(const text of ['Invite to phone app','Invite to the phone app','Only the Admin can make someone Super.','They paste both into the phone app'])assert.ok(invite.includes(text),text);
 for(const old of ['iPhone app','Mac admin','Supervisor access'])assert.ok(!invite.includes(old),old);
 const ready={version:1,requestId:'A'.repeat(22),state:'prepared',reason:'none',targetId:'person_'+'a'.repeat(32),invitationId:'B'.repeat(22),checkedAt:1,expiresAt:2,delivery:{text:vector.text,passphrase:vector.passphrase,keyUntil:3}} as never;
 assert.equal(invitationOutcome(ready),'Invitation ready. Scan the code once, or send the invitation and its passphrase separately.');
 const qr=renderToStaticMarkup(createElement(PhoneInvitationQr,{text:vector.text,passphrase:vector.passphrase}));
 assert.match(qr,/Scan once in the zeroOS phone app/);assert.match(qr,/One scan includes the invitation and passphrase, so nothing else needs sending\./);
 assert.doesNotMatch(qr.replace(/<svg[\s\S]*<\/svg>/g,''),FORBIDDEN);
});
