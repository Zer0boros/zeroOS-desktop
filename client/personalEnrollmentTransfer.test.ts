import test from 'node:test';import assert from 'node:assert/strict';
import {invitationShareLink,consumeInvitationFragment,comparisonCode,PERSONAL_ORIGIN} from '../shared/contracts/personalEnrollment.js';
test('share secret is fragment-only and removed synchronously without storing it',()=>{
 const secret='q'.repeat(43),url=new URL(invitationShareLink(secret,PERSONAL_ORIGIN));assert.equal(url.search,'');assert.equal(url.origin,PERSONAL_ORIGIN);
 const calls:unknown[][]=[];const history={replaceState:(...args:unknown[])=>{calls.push(args)}};
 assert.equal(consumeInvitationFragment(url,history,PERSONAL_ORIGIN),secret);assert.deepEqual(calls,[[null,'','/']]);
 assert.throws(()=>consumeInvitationFragment(new URL(PERSONAL_ORIGIN+'/#invite=wrong'),history,PERSONAL_ORIGIN));assert.deepEqual(calls.at(-1),[null,'','/']);
 assert.equal(consumeInvitationFragment(new URL('https://wrong.invalid/#invite='+secret),history,PERSONAL_ORIGIN),'');
 assert.throws(()=>invitationShareLink('short',PERSONAL_ORIGIN));assert.equal(comparisonCode('abcdef012345'+'0'.repeat(52)),'ABCD–EF01–2345');
});
test('Connection04: invitation links and fragments are bound to the server-selected origin of each deployment',()=>{
 const secret='r'.repeat(43),a='https://alpha.example.test',b='https://beta.example.test:9443';
 assert.equal(invitationShareLink(secret,a),a+'/#invite='+secret);assert.equal(invitationShareLink(secret,b),b+'/#invite='+secret);
 for(const bad of ['','http://alpha.example.test','https://alpha.example.test/','https://u@alpha.example.test','https://10.0.0.1','https://alpha.example.test:443','https://ALPHA.example.test','javascript:alert(1)'])assert.throws(()=>invitationShareLink(secret,bad),bad);
 const history={replaceState:()=>{}};
 assert.equal(consumeInvitationFragment(new URL(a+'/#invite='+secret),history,a),secret);
 assert.equal(consumeInvitationFragment(new URL(a+'/#invite='+secret),history,b),'','link for deployment A is inert on deployment B');
 assert.equal(consumeInvitationFragment(new URL(PERSONAL_ORIGIN+'/#invite='+secret),history,a),'','legacy link is inert under a stored profile');
 assert.equal(consumeInvitationFragment(new URL(a+'/#invite='+secret),history,''),'','no page origin, no secret');
});
