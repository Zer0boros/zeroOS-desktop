/** Routine-safe: pure in-memory codecs and a checked-in synthetic vector; no sockets, models, canonical roots or process effects. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createCipheriv, hkdfSync} from 'node:crypto';
import {P3CodecError, p3Base64url, p3DecodeBase64url} from '../shared/contracts/p3Wire.js';
import {decodeP3InvitationEnvelope, decodeP3Passphrase, encodeP3Passphrase, parseP3InvitationContent, serializeP3InvitationContent, validateP3InvitationContent} from '../shared/contracts/p3Invitation.js';
import {decodeP3SidecarHeader, encodeP3SidecarHeader} from '../shared/contracts/p3SidecarHeader.js';
import {openP3Invitation, sealP3Invitation} from './p3InvitationCrypto.js';
const vector = JSON.parse(fs.readFileSync(new URL('../shared/contracts/p3Codec.vectors.json', import.meta.url), 'utf8'));
const content = vector.invitation.content;
const bytes = (s: string) => Buffer.from(s, 'hex');
const fail = (fn: () => unknown, code: string) => assert.throws(fn, (e: unknown) => e instanceof P3CodecError && e.code === code);
const sidecar = {...vector.sidecar, connectionId: bytes(vector.sidecar.connectionIdHex)};
const headerValue = {connectionId: sidecar.connectionId, stableNodeId: sidecar.stableNodeId, nodeKey: sidecar.nodeKey, tags: sidecar.tags};
/** Independent test-only construction. No production randomness injection/export. */
function sealFixture(plain: Uint8Array): string {
  const h = bytes(vector.invitation.headerHex);
  const key = Buffer.from(hkdfSync('sha256', bytes(vector.invitation.secretHex), h.subarray(10,26), Buffer.from('zeroos-invite-v1'), 32));
  const cipher = createCipheriv('chacha20-poly1305', key, h.subarray(26), {authTagLength:16}); cipher.setAAD(h, {plaintextLength: plain.byteLength});
  return 'zoi1.' + Buffer.concat([h,cipher.update(plain),cipher.final(),cipher.getAuthTag()]).toString('base64url');
}
function rawHeader(values: {type: number; value: Uint8Array}[]): Buffer {
  const payload = Buffer.concat(values.map(({type,value}) => {const h=Buffer.alloc(3);h[0]=type;h.writeUInt16BE(value.byteLength,1);return Buffer.concat([h,value]);}));
  const fixed=Buffer.from('0d0a0d0a000d0a515549540a21000000','hex');fixed.writeUInt16BE(payload.length,14);return Buffer.concat([fixed,payload]);
}
const h1Values = () => [headerValue.connectionId,Buffer.from(headerValue.stableNodeId),Buffer.from(headerValue.nodeKey),Buffer.from(headerValue.tags.join(','))].map((value,i)=>({type:0xe0+i,value}));

test('P3 Crockford fixed vectors preserve all128bits and leading zeroes', () => {
  for (const v of vector.passphrases) {assert.equal(encodeP3Passphrase(bytes(v.hex)),v.text);assert.equal(Buffer.from(decodeP3Passphrase(v.text)).toString('hex'),v.hex);}
  const raw=vector.invitation.passphrase.replaceAll('-','').toLowerCase().replaceAll('0','o').replaceAll('1','l');
  assert.deepEqual(Buffer.from(decodeP3Passphrase(' '+raw+' ')),bytes(vector.invitation.secretHex));
  assert.deepEqual(decodeP3Passphrase('0'.repeat(25)+'I'),decodeP3Passphrase('0'.repeat(25)+'1'));
});
test('P3 Crockford rejects overflow, unsupported characters, wrong length and unbounded input', () => {
  for(const v of [null,1,'','0'.repeat(25),'0'.repeat(27),'8'+'0'.repeat(25),'U'.repeat(26),'0'.repeat(25)+'*','0'.repeat(25)+'\n','0'.repeat(25)+'é',' '.repeat(129),'\t'+vector.invitation.passphrase])fail(()=>decodeP3Passphrase(v),'invitePassphraseMalformed');
  for(const n of [0,15,17])fail(()=>encodeP3Passphrase(new Uint8Array(n)),'invitePassphraseMalformed');
});
test('P3 reviewed ASCII-only passphrase rejects Unicode case-fold aliases', () => {
  for(const tail of ['ı','ſ','ｉ','Ｏ','é','\u00a0'])fail(()=>decodeP3Passphrase('0'.repeat(25)+tail),'invitePassphraseMalformed');
});
test('P3 reviewed integer JSON refuses rounding, underflow and noncanonical numeric tokens', () => {
  for(const key of ['claimUntil','keyUntil'])for(const token of ['9007199254740991.1','1.00000000000000001','1e-999','1e0','1.0','0.0','0e99','-0']) {
    const raw=vector.invitation.plaintext.replace('"'+key+'":1800000300000','"'+key+'":'+token);
    fail(()=>parseP3InvitationContent(Buffer.from(raw)),'inviteContentInvalid');
  }
});
test('P3 content fixed vector serializes exactly and explicit443 normalizes', () => {
  assert.equal(Buffer.from(serializeP3InvitationContent(content)).toString('utf8'),vector.invitation.plaintext);
  assert.deepEqual(parseP3InvitationContent(Buffer.from(vector.invitation.plaintext)),content);
  assert.equal(validateP3InvitationContent({...content,origin:'https://zeroos.home.arpa:443'}).origin,content.origin);
  assert.equal(validateP3InvitationContent({...content,origin:'https://ZEROos.HOME.arpa:443'}).origin,content.origin);
  assert.ok(Object.isFrozen(validateP3InvitationContent(content)));
  for(const kind of ['new-person','add-device','recovery'])assert.equal(validateP3InvitationContent({...content,kind}).kind,kind,'kind is wording only');
});
test('P3 content rejects missing, extra and wrong-typed fields without a coercion', () => {
  for(const key of Object.keys(content)){const missing={...content};delete missing[key];fail(()=>validateP3InvitationContent(missing),'inviteContentInvalid');fail(()=>validateP3InvitationContent({...content,[key]:null}),'inviteContentInvalid');}
  for(const value of [null,[],{...content,extra:true},{...content,v:'1'},{...content,v:2},{...content,kind:'admin'},{...content,serverId:'srv'+'A'.repeat(16)},{...content,serverId:'srv'+'1'.repeat(16)},{...content,caPin:'sha256:'+'A'.repeat(64)},{...content,authKey:'secret'},{...content,authKey:'tskey-auth-'+ 'x'.repeat(128)}])fail(()=>validateP3InvitationContent(value),'inviteContentInvalid');
});
test('P3 content times, canonicalbase64 and opaque secret bounds refuse malformed values', () => {
  for(const key of ['claimUntil','keyUntil'])for(const value of [-1,-0,1.2,Infinity,NaN,Number.MAX_SAFE_INTEGER+1,'1800000300000'])fail(()=>validateP3InvitationContent({...content,[key]:value}),'inviteContentInvalid');
  assert.equal(validateP3InvitationContent({...content,keyUntil:0}).keyUntil,0,'a codec does not decide expiration');
  for(const key of ['claim','inviteId'])for(const value of ['',content[key]+'=',content[key]+'A',content[key].slice(0,-1),content[key].slice(0,-1)+'!'])fail(()=>validateP3InvitationContent({...content,[key]:value}),'inviteContentInvalid');
  const noncanonical=content.claim.slice(0,-1)+String.fromCharCode(content.claim.charCodeAt(content.claim.length-1)+1);
  fail(()=>validateP3InvitationContent({...content,claim:noncanonical}),'inviteContentInvalid');
});
test('P3 origin has no path, credentials, port changes, IP, escaping or silent URL repair', () => {
  for(const origin of ['http://zeroos.home.arpa','HTTPS://zeroos.home.arpa','https://zeroos.home.arpa/','https://zeroos.home.arpa:0443','https://zeroos.home.arpa:8443','https://u:p@zeroos.home.arpa','https://zeroos.home.arpa?x','https://zeroos.home.arpa#x','https://zeroos.home.arpa.','https://.zeroos.home.arpa','https://-zeroos.home.arpa','https://zeroos..home.arpa','https://%7aeroos.home.arpa','https://127.0.0.1','https://2130706433','https://0x7f000001','https://[::1]','https://zéroos.home.arpa','https://'+ 'a'.repeat(64)+'.example',' https://zeroos.home.arpa'])fail(()=>validateP3InvitationContent({...content,origin}),'inviteContentInvalid');
});
test('P3 JSON rejects duplicates including escaped aliases, nested shapes and numeric junk', () => {
  const raw=vector.invitation.plaintext;
  for(const value of [raw.replace('{','{"v":1,'),raw.replace('{','{"\\u0076":1,'),raw.replace('"v":1','"v":{}'),raw.replace('"v":1','"v":[]'),raw.replace('"v":1','"v":true'),raw.replace('"v":1','"v":1e999'),raw.replace('"v":1','"v":01'),raw.replace('"v":1','"v":NaN'),raw.slice(0,-1)+',}',raw+'{}',raw.replace('{','{"__proto__":1,'),raw.replace('new-person','new\\uD800-person')])fail(()=>parseP3InvitationContent(Buffer.from(value)),'inviteContentInvalid');
});
test('P3 content enforces exactbyte budget and fatalUTF8/BOM policy', () => {
  const plain=Buffer.from(vector.invitation.plaintext),exact=Buffer.concat([plain,Buffer.alloc(768-plain.length,0x20)]);
  assert.deepEqual(parseP3InvitationContent(exact),content);
  for(const value of [Buffer.concat([exact,Buffer.from(' ')]),Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),plain]),Buffer.from([0xc0,0x80]),Buffer.from([0xed,0xa0,0x80]),Buffer.from([0xf0,0x9f]),Buffer.from('')])fail(()=>parseP3InvitationContent(value),'inviteContentInvalid');
});
test('P3 fixed independentHKDF/AEAD vector opens byte-for-byte', () => {
  assert.equal(sealFixture(Buffer.from(vector.invitation.plaintext)),vector.invitation.text);
  assert.deepEqual(openP3Invitation(vector.invitation.text,vector.invitation.passphrase),content);
  const envelope=decodeP3InvitationEnvelope(vector.invitation.text);
  assert.equal(Buffer.from(envelope.header).toString('hex'),vector.invitation.headerHex);
  assert.equal(Buffer.from(envelope.ciphertext).toString('hex'),vector.invitation.ciphertextHex);
  assert.equal(Buffer.from(envelope.tag).toString('hex'),vector.invitation.tagHex);
});
test('P3 productionseal uses freshCSPRNG material and remains interoperable with the decoder', () => {
  const first=sealP3Invitation(content),second=sealP3Invitation(content);
  assert.notEqual(first.passphrase,second.passphrase);assert.notEqual(first.text,second.text);
  assert.deepEqual(openP3Invitation(first.text,first.passphrase),content);assert.deepEqual(openP3Invitation(second.text,second.passphrase),content);
  fail(()=>sealP3Invitation({...content,extra:'refuse-before-encryption'}),'inviteContentInvalid');
});
for(const v of vector.negativeInvitations)test('P3 golden negative '+v.name,()=>fail(()=>openP3Invitation(v.text,v.passphrase),v.error));
test('P3 envelope bounds/canonicalbase64 reject before decryption', () => {
  for(const value of [null,{},'',vector.invitation.text+'=','ZOI1.'+vector.invitation.text.slice(5),'zoi1.a','zoi1.'+'A'.repeat(1196),'zoi1.'+Buffer.alloc(53).toString('base64url'),vector.invitation.text+'\n'])fail(()=>openP3Invitation(value,vector.invitation.passphrase),'inviteFormatUnsupported');
  const last=vector.invitation.text.at(-1), alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  if(vector.invitation.text.slice(5).length%4!==0){const changed=vector.invitation.text.slice(0,-1)+alphabet[alphabet.indexOf(last)+1];fail(()=>openP3Invitation(changed,vector.invitation.passphrase),'inviteFormatUnsupported');}
});
test('P3 authenticated malformedJSON and oversize plaintext never return partial content',()=>{
  for(const plain of [Buffer.from('{"v":1,"v":1}'),Buffer.from('{"v":'),Buffer.alloc(769,0x20),Buffer.from('null')])fail(()=>openP3Invitation(sealFixture(plain),vector.invitation.passphrase),'inviteContentInvalid');
});
test('P3 errors contain stablecodes and never secret, ciphertext, passphrase or plaintext',()=>{
  try{openP3Invitation(vector.invitation.text,vector.passphrases[2].text);assert.fail('expected refusal');}catch(e){assert.ok(e instanceof P3CodecError);const diagnostic=String(e)+JSON.stringify(e);for(const secret of [content.authKey,content.claim,vector.invitation.passphrase,vector.invitation.text])assert.ok(!diagnostic.includes(secret));assert.ok(!('cause' in e));}
});
test('P3 base64 canonical helper round-trips allshorttail lengths and refuses aliases',()=>{
  for(let size=1;size<=40;size++){const value=Uint8Array.from({length:size},(_,i)=>i*7%256);assert.deepEqual(p3DecodeBase64url(p3Base64url(value),100,'inviteContentInvalid'),value);}
  for(const v of ['AB','AAB','AAAA=','AAAA/','AAAA+','A'])fail(()=>p3DecodeBase64url(v,100,'inviteContentInvalid'),'inviteContentInvalid');
});
test('H1 exact independentfourTLV vector encodes and decodes',()=>{
  const expected=bytes(vector.sidecar.headerHex);assert.equal(Buffer.from(encodeP3SidecarHeader(headerValue)).toString('hex'),expected.toString('hex'));
  assert.equal(rawHeader(h1Values()).toString('hex'),expected.toString('hex'));
  const result=decodeP3SidecarHeader(expected);assert.equal(result.status,'complete');if(result.status!=='complete')throw Error('expected complete');
  assert.deepEqual(Buffer.from(result.untrustedIdentity.connectionId),headerValue.connectionId);assert.equal(result.untrustedIdentity.stableNodeId,headerValue.stableNodeId);assert.deepEqual(result.untrustedIdentity.tags,headerValue.tags);assert.equal(result.bytesRead,vector.sidecar.expectedConsumed);
});
test('H1 everyfragment boundary is incomplete until complete; caller TLS bytes remain untouched',()=>{
  const header=bytes(vector.sidecar.headerHex);
  for(let i=0;i<header.length;i++){const result=decodeP3SidecarHeader(header.subarray(0,i));assert.equal(result.status,'incomplete',String(i));if(result.status==='incomplete'){assert.ok(result.neededBytes>i);assert.ok(result.neededBytes<=1040);}}
  const tls=bytes(vector.sidecar.tlsPrefixHex),combined=Buffer.concat([header,tls]),result=decodeP3SidecarHeader(combined);
  assert.equal(result.status,'complete');if(result.status==='complete')assert.deepEqual(combined.subarray(result.bytesRead),tls);
  const twice=decodeP3SidecarHeader(Buffer.concat([header,header]));assert.equal(twice.status,'complete');if(twice.status==='complete')assert.equal(twice.bytesRead,header.length,'exactly one header is consumed, caller TLS must reject the second');
});
for(const v of vector.negativeSidecarRecipes)test('H1 golden negative '+v.name,()=>{const h=bytes(vector.sidecar.headerHex);h[v.offset]^=v.xor;fail(()=>decodeP3SidecarHeader(h),v.error);});
test('H1 missing, duplicate, reordered, unknown and extraTLVs refuse',()=>{
  const all=h1Values();
  for(const values of [[],all.slice(0,3),[all[0],all[0],all[2],all[3]],[all[1],all[0],all[2],all[3]],[...all,{type:0xe4,value:Buffer.from('x')}],[...all.slice(0,3),{type:0xf0,value:all[3].value}]])fail(()=>decodeP3SidecarHeader(rawHeader(values)),'sidecarHeaderInvalid');
  const oversized=bytes(vector.sidecar.headerHex);oversized.writeUInt16BE(1025,14);fail(()=>decodeP3SidecarHeader(oversized.subarray(0,16)),'sidecarHeaderInvalid');
  const overrun=bytes(vector.sidecar.headerHex);overrun.writeUInt16BE(1024,17);fail(()=>decodeP3SidecarHeader(overrun),'sidecarHeaderInvalid');
});
test('H1 strictfield lengths, UTF8, controls and tag grammar refuse',()=>{
  const all=h1Values();
  for(const [index,value] of [[0,Buffer.alloc(15)],[0,Buffer.alloc(17)],[1,Buffer.alloc(0)],[1,Buffer.alloc(65,0x61)],[1,Buffer.from([0xff])],[1,Buffer.from('n\ncontrol')],[1,Buffer.from('n\u0085control')],[2,Buffer.from('nodekey:'+'B'.repeat(64))],[2,Buffer.from('nodekey:'+'a'.repeat(63))],[3,Buffer.from('')],[3,Buffer.from('tag:ok,tag:ok')],[3,Buffer.from('tag:ok, tag:no')],[3,Buffer.from('tag:UPPER')],[3,Buffer.from('tag:a,')],[3,Buffer.from([0xff])],[3,Buffer.alloc(513,0x61)]] as [number,Buffer][]){const changed=[...all];changed[index]={...all[index],value};fail(()=>decodeP3SidecarHeader(rawHeader(changed)),'sidecarHeaderInvalid');}
  fail(()=>encodeP3SidecarHeader({...headerValue,stableNodeId:'\ud800'}),'sidecarHeaderInvalid');
});
test('H1 parsing establishes no role, selected-server tag, replay or peer authentication',()=>{
  const untrusted={...headerValue,tags:['tag:foreign-server','tag:extra']};const h=encodeP3SidecarHeader(untrusted);
  for(let i=0;i<2;i++){const parsed=decodeP3SidecarHeader(h);assert.equal(parsed.status,'complete');if(parsed.status==='complete'){assert.deepEqual(parsed.untrustedIdentity.tags,untrusted.tags);assert.deepEqual(Object.keys(parsed).sort(),['bytesRead','status','untrustedIdentity']);}}
  fail(()=>encodeP3SidecarHeader({...headerValue,role:'Admin'} as typeof headerValue),'sidecarHeaderInvalid');
});
test('H1 decoder respects byteOffset and does not alias mutable input buffers',()=>{
  const header=bytes(vector.sidecar.headerHex),wrapped=Buffer.concat([Buffer.from('prefix'),header,Buffer.from('suffix')]);
  const parsed=decodeP3SidecarHeader(wrapped.subarray(6,6+header.length));assert.equal(parsed.status,'complete');
  if(parsed.status==='complete'){const before=Buffer.from(parsed.untrustedIdentity.connectionId);wrapped.fill(0);assert.deepEqual(Buffer.from(parsed.untrustedIdentity.connectionId),before);assert.ok(Object.isFrozen(parsed.untrustedIdentity.tags));}
});
