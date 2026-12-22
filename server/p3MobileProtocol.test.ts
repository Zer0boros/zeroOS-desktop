import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {
  parseMobileRequest, validateMobileEnrollmentIntent, validateMobileApprovalIntent,
  mobileEnrollmentTranscript, mobilePossessionTranscript, mobileApprovalTranscript,
  mobileEnrollmentReadBack, mobileCompareCode, mobileApprovalIntentHash, mobileKeyId,
  verifyMobileEnrollment, verifyMobileApproval, mobileRequestTimeValid, MobileProtocolError,
} from './p3MobileProtocol.js';

// Public-only interoperability vectors; no generated/stored private key or runtime owner.
const {readPublicGuardFiles}=await import(new URL('../scripts/repository-privacy.mjs',import.meta.url).href) as {
 readPublicGuardFiles:(root:string)=>Promise<Array<[string,Buffer]>|null>;
};
const archive=Boolean(await readPublicGuardFiles(fileURLToPath(new URL('../',import.meta.url))));
const referenceOnly=archive?{skip:'Frozen reference vectors require the full engineering checkout.'}:{};
const v = archive ? null : JSON.parse(fs.readFileSync(new URL('../docs/reports/engineering/2026-11-07-mobile-contract-v1/vectors.json', import.meta.url), 'utf8'));
// Keep parser and clock tests independent of the external interoperability corpus.
const requestBytes = Buffer.alloc(16);
requestBytes.writeUIntBE(1_750_000_000_000, 0, 6);
const request = archive ? { id: requestBytes.toString('base64url'), at: requestBytes.readUIntBE(0, 6) } : v.requestId;
const create = archive
  ? { version: 1, requestId: request.id, displayName: 'Test phone', expectedRevision: 0, grantRevision: 1 }
  : v.examples.create;
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const begin = () => Buffer.from(v.begin.canonical);
const deny = (run: () => unknown) => assert.throws(run, error => error instanceof MobileProtocolError && error.code === 'MOBILE_INVALID' && error.message === 'Mobile request unavailable.' && !('cause' in error));

test('new request decoders cover all seven frozen routes, including revision zero',referenceOnly, () => {
  assert.deepEqual(parseMobileRequest('/enroll/begin', begin()), v.begin.body);
  assert.deepEqual(parseMobileRequest('/enroll/finish', bytes(v.examples.enrollFinish)), v.examples.enrollFinish);
  assert.deepEqual(parseMobileRequest('/users/phone-invitations', bytes(create)), create);
  const status = {version: 1, requestId: v.requestId.id};
  assert.deepEqual(parseMobileRequest('/users/phone-invitations/status', bytes(status)), status);
  assert.deepEqual(parseMobileRequest('/users/approvals/challenge', bytes(v.examples.challenge)), v.examples.challenge);
  assert.deepEqual(parseMobileRequest('/users/approvals/complete', bytes(v.examples.complete)), v.examples.complete);
  const approvalStatus = {version: 1, challengeId: v.approval.intent.challengeId};
  assert.deepEqual(parseMobileRequest('/users/approvals/status', bytes(approvalStatus)), approvalStatus);
});

test('new packets cannot request roles, host privilege, key adoption or legacy dispatch',referenceOnly, () => {
  for (const extra of [{super: true}, {host: true}, {targetId: v.enrollment.intent.targetId}, {canInvite: true}]) deny(() => parseMobileRequest('/users/phone-invitations', bytes({...create, ...extra})));
  deny(() => parseMobileRequest('/enroll/finish', bytes({...v.examples.enrollFinish, publicKey: v.publics.request})));
  deny(() => parseMobileRequest('/enroll/finish', bytes({...v.examples.enrollFinish, kind: 'device-key'})));
  deny(() => parseMobileRequest('/users/approvals/challenge', bytes({...v.examples.challenge, target: {...v.examples.challenge.target, super: false}})));
  // A comma in a property name must not collide with a joined list of expected names.
  deny(() => parseMobileRequest('/users/approvals/status', bytes({'challengeId,version': v.approval.intent.challengeId})));
});

test('raw decoding refuses duplicate keys, malformed UTF8/BOM and structural overflow', () => {
  const raw = JSON.stringify(create);
  for (const bad of [raw.replace('"version":1', '"version":1,"version":1'), raw.replace('"version":1', '"version":1,"\\u0076ersion":1'), '\ufeff'+raw, raw+' false', '['.repeat(17)+'0'+']'.repeat(17), ' '.repeat(8193)]) deny(() => parseMobileRequest('/users/phone-invitations', Buffer.from(bad)));
  for (const bad of [[0xc0,0xaf], [0xed,0xa0,0x80], [0xff]]) deny(() => parseMobileRequest('/users/phone-invitations', Buffer.from(bad)));
});

test('wire integer grammar rejects rounding, exponents, negative zero and booleans', () => {
  const raw = JSON.stringify({...create, expectedRevision: 0});
  for (const token of ['-0','-1','1.0','1e0','1e-999','9007199254740992','9007199254740991.1','true','"0"']) deny(() => parseMobileRequest('/users/phone-invitations', Buffer.from(raw.replace('"expectedRevision":0', '"expectedRevision":'+token))));
  assert.equal(parseMobileRequest('/users/phone-invitations', bytes({...create, expectedRevision: Number.MAX_SAFE_INTEGER})).expectedRevision, Number.MAX_SAFE_INTEGER);
  deny(() => parseMobileRequest('/users/phone-invitations', bytes({...create, grantRevision: 0})));
});

test('display names use trimmed UTF16 bounds and never normalize Unicode', () => {
  for (const displayName of ['', ' ', 'Name ', ' Name', 'a\n', '\u0085', '\ud800', '\udfff', '🟦'.repeat(41)]) deny(() => parseMobileRequest('/users/phone-invitations', bytes({...create, displayName})));
  for (const displayName of ['🟦'.repeat(40), 'Zoe\u0308', 'Zoë']) assert.equal(parseMobileRequest('/users/phone-invitations', bytes({...create, displayName})).displayName, displayName);
});

test('begin accepts only exact canonical bytes, preserving bootstrap binding',referenceOnly, () => {
  for (const raw of [' '+v.begin.canonical, v.begin.canonical+'\n', JSON.stringify(v.begin.body, null, 2), JSON.stringify(Object.fromEntries(Object.entries(v.begin.body).reverse()))]) deny(() => parseMobileRequest('/enroll/begin', Buffer.from(raw)));
});

test('signed invitation requests accept noncanonical JSON', () => {
  // Other signed HTTP calls bind actual wire bytes; they need not be canonical JSON.
  assert.deepEqual(parseMobileRequest('/users/phone-invitations', Buffer.from(JSON.stringify(create, null, 2))), create);
});

test('all three key roles are distinct and the published curve/encoding is enforced',referenceOnly, () => {
  const canonical = (b: Record<string, unknown>) => '{'+Object.keys(b).sort().map(k=>JSON.stringify(k)+':'+JSON.stringify(b[k])).join(',')+'}';
  for (const replacement of [{browserKey: v.publics.device}, {publicKey: v.publics.approval}, {approvalKey: {profile:'p256-biometry-current-set-v1',publicKey:v.publics.request}}]) deny(() => parseMobileRequest('/enroll/begin', Buffer.from(canonical({...v.begin.body,...replacement}))));
  for (const key of [v.publics.approval+'=', v.publics.approval.slice(1)]) deny(() => mobileKeyId(key));
  assert.equal(mobileKeyId(v.publics.approval), v.enrollment.approvalKeyId);
});

test('invalid curve point is refused by the shipped key parser', () => {
  const offCurve = Buffer.concat([Buffer.from('3059301306072a8648ce3d020106082a8648ce3d03010703420004','hex'),Buffer.alloc(64)]).toString('base64url');
  deny(() => mobileKeyId(offCurve));
  deny(() => mobileKeyId('A'.repeat(122)));
});

test('base64url unused bits and signature sizes are rejected before verification',referenceOnly, () => {
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_', sig=v.examples.complete.signature;
  const alias=sig.slice(0,-1)+alphabet[alphabet.indexOf(sig.at(-1))+1];
  for (const signature of [sig+'=', alias, sig.slice(1), Buffer.alloc(65).toString('base64url')]) deny(() => parseMobileRequest('/users/approvals/complete', bytes({...v.examples.complete, signature})));
});

test('production enrollment and approval bytes match all frozen interoperability vectors',referenceOnly, () => {
  assert.deepEqual(validateMobileEnrollmentIntent(v.enrollment.intent), v.enrollment.intent);
  assert.deepEqual(validateMobileApprovalIntent(v.approval.intent), v.approval.intent);
  assert.equal(mobileEnrollmentTranscript(v.enrollment.intent).toString('hex'), v.enrollment.deviceTranscriptHex);
  assert.equal(mobilePossessionTranscript(v.enrollment.intent).toString('hex'), v.enrollment.possessionTranscriptHex);
  assert.equal(mobileApprovalTranscript(v.approval.intent).toString('hex'), v.approval.transcriptHex);
  assert.equal(mobileEnrollmentReadBack(v.enrollment.intent), v.enrollment.readBack);
  assert.equal(mobileCompareCode(v.enrollment.readBack), v.enrollment.compareCode);
  assert.equal(mobileApprovalIntentHash(v.approval.intent), v.approval.intentSha256);
});

test('snapshot validates service-specific peer, ID grammar, revision and lifetime bounds',referenceOnly, () => {
  for (const extra of [{serverId:'bad'}, {origin:'http://example.invalid'}, {storeId:''}, {storeId:'x'.repeat(81)}, {targetId:'admin'}, {epoch:-1}, {issuedAt:v.enrollment.intent.expiresAt}, {expiresAt:v.enrollment.intent.issuedAt+120001}]) deny(() => validateMobileEnrollmentIntent({...v.enrollment.intent,...extra}));
  for (const peer of [{...v.enrollment.intent.peer,tag:'tag:wrong'}, {...v.enrollment.intent.peer,stableId:'é'.repeat(33)}, {...v.enrollment.intent.peer,nodeKey:'nodekey:'+'A'.repeat(64)}]) deny(() => validateMobileEnrollmentIntent({...v.enrollment.intent,peer}));
  assert.equal(validateMobileEnrollmentIntent({...v.enrollment.intent,storeId:'historical-store',accountRevision:0}).accountRevision,0);
  deny(() => validateMobileApprovalIntent({...v.approval.intent, expiresAt:v.approval.intent.issuedAt+60001}));
  for (const name of ['credentialRevision','approvalKeyRevision','grantRevision']) deny(() => validateMobileApprovalIntent({...v.approval.intent,actor:{...v.approval.intent.actor,[name]:0}}));
});

test('validated snapshots are deeply frozen, detached and reject exotic input objects',referenceOnly, () => {
  const original=structuredClone(v.enrollment.intent), result=validateMobileEnrollmentIntent(original);
  original.peer.nodeKey='changed';original.approvalKey.publicKey='changed';
  assert.deepEqual(result,v.enrollment.intent);
  assert(Object.isFrozen(result)&&Object.isFrozen(result.peer)&&Object.isFrozen(result.approvalKey));
  deny(() => validateMobileEnrollmentIntent(Object.assign(Object.create({extra:1}),v.enrollment.intent)));
  const accessor={...v.enrollment.intent};Object.defineProperty(accessor,'displayName',{get:()=>{assert.fail('getter executed');},enumerable:true});deny(()=>validateMobileEnrollmentIntent(accessor));
  deny(() => validateMobileEnrollmentIntent({...v.enrollment.intent,[Symbol('hidden')]:true}));
});

test('enrollment requires both role-separated signatures for the reserved ceremony',referenceOnly, () => {
  assert(verifyMobileEnrollment(v.enrollment.intent,v.examples.enrollFinish));
  for (const update of [{id:v.enrollment.intent.credentialId}, {signature:v.enrollment.signatures.approvalKeyPossession}, {approvalSignature:v.enrollment.signatures.device}, {approvalSignature:v.approval.signature}]) assert.equal(verifyMobileEnrollment(v.enrollment.intent,{...v.examples.enrollFinish,...update}),false);
  assert.equal(verifyMobileEnrollment({...v.enrollment.intent,displayName:'Changed'},v.examples.enrollFinish),false);
});

test('approval signature must use enrolled key ID and exact challenge ID',referenceOnly, () => {
  assert(verifyMobileApproval(v.approval.intent,v.examples.complete,v.publics.approval));
  assert.equal(verifyMobileApproval(v.approval.intent,v.examples.complete,v.publics.request),false);
  assert.equal(verifyMobileApproval(v.approval.intent,{...v.examples.complete,challengeId:v.enrollment.intent.credentialId},v.publics.approval),false);
  assert.equal(verifyMobileApproval({...v.approval.intent,actor:{...v.approval.intent.actor,approvalKeyId:mobileKeyId(v.publics.device)}},v.examples.complete,v.publics.approval),false);
});

test('every approval actor and target binding is signed; this is not an access grant',referenceOnly, () => {
  for(const group of ['actor','target'])for(const key of Object.keys(v.approval.intent[group])){
    if(key==='peer')continue;
    const changed=structuredClone(v.approval.intent),value=changed[group][key];
    changed[group][key]=typeof value==='number'?value+1:typeof value==='string'?value+'x':null;
    if(value===null)changed[group][key]='sha256:'+'0'.repeat(64);
    assert.equal(verifyMobileApproval(changed,v.examples.complete,v.publics.approval),false,group+'.'+key);
  }
  assert.equal(verifyMobileApproval({...v.approval.intent,epoch:v.approval.intent.epoch+1},v.examples.complete,v.publics.approval),false);
});

test('new request clock boundaries are inclusive; unknown or expired time refuses', () => {
  const at=request.at,id=request.id;
  assert(mobileRequestTimeValid(id,at+120000));assert(mobileRequestTimeValid(id,at-30000));
  for(const now of [at+120001,at-30001,at+86400000,-1,NaN,1.5])assert.equal(mobileRequestTimeValid(id,now),false);
  assert.equal(mobileRequestTimeValid(id+'=',at),false);
});

test('refusals do not include secrets or input diagnostics', () => {
  const secret='never-log-this-secret';
  try{parseMobileRequest('/users/phone-invitations',bytes({...create,secret}));assert.fail('expected refusal');}catch(error){assert(error instanceof MobileProtocolError);assert(!String(error).includes(secret));assert(!JSON.stringify(error).includes(secret));}
});

test('unknown intent objects refuse oversized/shared graphs before traversal expands them',referenceOnly, () => {
  let reads=0;
  const leaf={...v.enrollment.intent};
  Object.defineProperty(leaf,'displayName',{enumerable:true,get:()=>{reads++;return 'name';}});
  let graph:unknown={leaf};for(let i=0;i<14;i++)graph={a:graph,b:graph,c:graph};
  deny(()=>validateMobileEnrollmentIntent(graph));assert.equal(reads,0);
  deny(()=>validateMobileEnrollmentIntent({...v.enrollment.intent,displayName:'x'.repeat(32769)}));
});

test('shared object traversal is bounded without an interoperability fixture', () => {
  // A shared, valid-data DAG otherwise expands toward millions of visits at depth16.
  let visits=0;
  let data:unknown=new Proxy({leaf:'x'.repeat(2048)},{getOwnPropertyDescriptor(target,key){
    if(++visits>32)throw Error('bounded test sentinel');
    return Reflect.getOwnPropertyDescriptor(target,key);
  }});
  for(let i=0;i<14;i++)data={a:data,b:data,c:data};
  deny(()=>validateMobileEnrollmentIntent(data));assert(visits<=16,'byte budget must stop before expanding a large shared graph');
});

test('valid signed request at byte ceiling passes; one extra byte refuses', () => {
  const raw=JSON.stringify(create),pad=' '.repeat(8192-Buffer.byteLength(raw));
  assert.deepEqual(parseMobileRequest('/users/phone-invitations',Buffer.from(raw+pad)),create);
  deny(()=>parseMobileRequest('/users/phone-invitations',Buffer.from(raw+pad+' ')));
});
