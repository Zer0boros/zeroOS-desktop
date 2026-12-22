// W62-r02: apple-app-site-association moved to W61 by decision D04b-7 (PROJECT-LEDGER.md "Step 04b decisions"): webcredentials only,
// no applinks, served on the 443 site for the exact RP host, private bind only. These 14 tests stay todo labelled 'pending W61'; they are
// not part of the 04b build. iOS-side and not tested here (aasa.json _meta.iosSideNotTested): the entitlement's ?mode=developer for the
// device test, and the Team ID that comes from the Owner later (app IDs stay placeholders).
// Plan: compat/z-04b-r02/TEST-PLAN-04b.md section D. Fixture: server/fixtures/ios04b/aasa.json (synthetic).
import test from 'node:test';
import assert from 'node:assert/strict';
import {PENDING_W61,aasa,pick} from './ios04b.fixture.js';

const negative=(id:string)=>pick(aasa.negatives,id);
const cases=['AASA-PORT-8443','AASA-HTTP','AASA-HOST-FOREIGN','AASA-HOST-UPPER','AASA-HOST-443-EXPLICIT','AASA-POST','AASA-HEAD','AASA-QUERY','AASA-SLASH','AASA-JSON-SUFFIX','AASA-ROOT-LEGACY','AASA-PUBLIC-BIND','AASA-XFF'].map(negative);
assert.equal(cases.length,aasa.negatives.length,'every negative is referenced');
assert.equal(negative('AASA-HOST-443-EXPLICIT').expect.startsWith('403'),true,'D04b-7 exact RP host: explicit :443 Host is refused');

test('W62 D1 AASA: GET /.well-known/apple-app-site-association with Host <rpId> returns 200 application/json and the exact body',{todo:PENDING_W61},()=>{
 // aasa.expectedBody (placeholders), aasa.response.contentType.
});
test('W62 D2 AASA: no redirect, no Location, no Set-Cookie, body at most 128 KiB',{todo:PENDING_W61},()=>{});
test('W62 D3 AASA: body keys are exactly ["webcredentials"]; an applinks key is rejected (D04b-7)',{todo:PENDING_W61},()=>{
 // aasa.expectedBodyKeys; aasa.rejectedVariants AASA-APPLINKS.
});
test('W62 D4 AASA: served without cookie or proof, while every other route keeps its existing guard',{todo:PENDING_W61},()=>{});
test('W62 D5 AASA: not served on the :8443 web host',{todo:PENDING_W61},()=>{});
test('W62 D6 AASA: no plain-http listener and no http->https redirect',{todo:PENDING_W61},()=>{});
test('W62 D7 AASA: foreign or case-variant Host is refused with the generic 403',{todo:PENDING_W61},()=>{});
test('W62 D8 AASA: explicit Host zeroos.home.arpa:443 is refused (D04b-7 exact RP host)',{todo:PENDING_W61},()=>{
 // negatives AASA-HOST-443-EXPLICIT -> 403 generic.
});
test('W62 D9 AASA: POST and HEAD are refused',{todo:PENDING_W61},()=>{});
test('W62 D10 AASA: query, trailing slash, .json suffix and root-level path variants are refused',{todo:PENDING_W61},()=>{});
test('W62 D11 AASA: the 443 site binds only a private address; a public bind is refused (D04b-7 private bind only)',{todo:PENDING_W61},()=>{
 // assertProfileBind (dc29146 shared/contracts/privateConnection.ts) / privateTransport checked(): bind-based, not peer-address filtering.
});
test('W62 D12 AASA: forwarding headers never change the outcome',{todo:PENDING_W61},()=>{});
test('W62 D13 AASA: the private Caddyfile renders a 443 site for <rpId> with no redirect and the same private bind',{todo:PENDING_W61},()=>{
 // Infra half of W61; compare with privateCaddyfile() output. Still AMBIGUOUS (plan D-Q2): Caddy-served static file vs proxied server route.
});
test('W62 D14 AASA: a stored-profile authority on 443 serves the same body for its own rpId only',{todo:PENDING_W61},()=>{});
