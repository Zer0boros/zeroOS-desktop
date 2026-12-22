/** Synthetic pure codecs and rendered markup only: no network, credentials or storage mutations. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {PhoneInvitationQr} from '../src/components/zeroos/users-access/PhoneInvitationQr';
import {encodeP3InvitationEnvelope, encodeP3Passphrase} from '../shared/contracts/p3Invitation';
import {encodeP3InvitationQr, decodeP3InvitationQr, P3_INVITATION_QR_MAX_CHARS} from '../shared/contracts/p3InvitationQr';
import {qrMatrix,qrSvg} from '../src/lib/zeroos/qr';
const vector=JSON.parse(readFileSync(new URL('../shared/contracts/p3Codec.vectors.json',import.meta.url),'utf8')).invitation;
const maxBytes=new Uint8Array(822);maxBytes.set([0x5a,0x4f,0x49,1,1,1]);
const maximum={text:encodeP3InvitationEnvelope(maxBytes),passphrase:encodeP3Passphrase(new Uint8Array(16).fill(255))};

test('the exact shared phone handoff vectors round-trip or refuse',()=>{
 const fixtures=JSON.parse(readFileSync(new URL('../shared/contracts/p3InvitationQr.vectors.json',import.meta.url),'utf8'));
 assert.equal(fixtures.format,'zeroos-invitation-qr-v1');
 for(const item of fixtures.positive){
  assert.deepEqual(decodeP3InvitationQr(item.qr),item.decoded,item.id);
  assert.equal(encodeP3InvitationQr(item.decoded.text,item.decoded.passphrase),item.qr,item.id);
 }
 for(const item of fixtures.negative) assert.throws(()=>decodeP3InvitationQr(item.value),/Invalid invitation QR\./,item.id);
});

test('one-scan wrapper preserves the exact envelope and canonical passphrase',()=>{
 const qr=encodeP3InvitationQr(vector.text,vector.passphrase);
 assert.equal(qr,`zoiqr1.${vector.passphrase.replaceAll('-','')}.${vector.text.slice(5)}`);
 assert.deepEqual(decodeP3InvitationQr(qr),{text:vector.text,passphrase:vector.passphrase});
 assert.equal(encodeP3InvitationQr(vector.text,vector.passphrase.toLowerCase()),qr);
});
test('scanner refuses noncanonical, malformed, oversized and unknown versions without echoing secrets',()=>{
 const qr=encodeP3InvitationQr(vector.text,vector.passphrase),parts=qr.split('.');
 for(const bad of [null,{},'',vector.text,' '+qr,qr+'\n',qr+'.extra',qr.replace('zoiqr1','zoiqr2'),
  `https://example.invalid/#${qr}`,`${parts[0]}.${parts[1].toLowerCase()}.${parts[2]}`,
  `${parts[0]}.${vector.passphrase}.${parts[2]}`,`${parts[0]}.Z${parts[1].slice(1)}.${parts[2]}`,
  `${parts[0]}.${parts[1]}.${parts[2]}=`,`${parts[0]}.${parts[1]}.AAAA`,qr+'A'.repeat(1200)]) {
  assert.throws(()=>decodeP3InvitationQr(bad),e=>e instanceof Error&&e.message==='Invalid invitation QR.');
 }
});
test('maximum frozen invitation fits one QR with retained quiet zone and no plaintext metadata',()=>{
 const qr=encodeP3InvitationQr(maximum.text,maximum.passphrase);
 assert.equal(qr.length,1130);assert.equal(qr.length,P3_INVITATION_QR_MAX_CHARS);
 assert.deepEqual(decodeP3InvitationQr(qr),maximum);
 const m=qrMatrix(qr),svg=qrSvg(qr);
 assert.ok(m.length>57&&m.length<=177);assert.ok(m.every(r=>r.length===m.length));
 assert.ok(svg.includes(`viewBox="0 0 ${m.length+8} ${m.length+8}"`));
 assert.ok(!svg.includes(qr)&&!svg.includes(maximum.passphrase));
 assert.throws(()=>qrMatrix('x'.repeat(2400)),/too long/);
});

test('delivery renders numeric QR artwork with private metadata excluded; malformed delivery keeps manual fallback',()=>{
 const html=renderToStaticMarkup(createElement(PhoneInvitationQr,vector));
 assert.match(html,/aria-label="Invitation QR code"/);
 assert.match(html,/<svg/);
 assert.match(html,/They still need approval/);
 assert.ok(!html.includes(vector.text)&&!html.includes(vector.passphrase));
 const fallback=renderToStaticMarkup(createElement(PhoneInvitationQr,{text:'invalid',passphrase:'invalid'}));
 assert.match(fallback,/Copy the invitation and passphrase below instead/);
 assert.doesNotMatch(fallback,/<svg|Invitation QR code/);
});
