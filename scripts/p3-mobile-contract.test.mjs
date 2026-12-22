import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {readPublicGuardFiles} from './repository-privacy.mjs';
// Frozen reference materials remain private. The existing archive scan rejects their presence.
const archive=Boolean(await readPublicGuardFiles(new URL('../',import.meta.url)));
const referenceOnly=archive?{skip:'Reference codec, schemas and vectors require the full engineering checkout.'}:{};
const c=archive?null:await import('../docs/reports/engineering/2026-11-07-mobile-contract-v1/reference-codec.mjs');
const require=createRequire(import.meta.url),Ajv=require('ajv');
const dir=new URL('../docs/reports/engineering/2026-11-07-mobile-contract-v1/',import.meta.url);
const read=n=>archive?null:JSON.parse(fs.readFileSync(new URL(n,dir),'utf8'));
const schema=read('wire.schema.json'),v=read('vectors.json'),routes=read('routes.json');
const ajv=new Ajv({allErrors:true});if(!archive)ajv.addSchema(schema);
const valid=(name,value)=>{const check=ajv.compile({$ref:schema.$id+'#/definitions/'+name});const yes=check(value);return {yes,errors:check.errors};};
const check=(name,value)=>{const result=valid(name,value);assert.equal(result.yes,true,JSON.stringify(result.errors));};
const deny=(name,value)=>assert.equal(valid(name,value).yes,false);
test('all published request/result definitions resolve and objects are closed',referenceOnly,()=>{
 for(const route of Object.values(routes.routes)){assert(schema.definitions[route.request]);assert(schema.definitions[route.reply]);}
 for(const [name,s]of Object.entries(schema.definitions)){assert.equal(s.additionalProperties,false,name);assert.deepEqual(new Set(s.required),new Set(Object.keys(s.properties)),name);}
});
test('positive wire examples including account/roles revision zero',referenceOnly,()=>{
 check('EnrollBegin',v.begin.body);check('EnrollmentIntent',v.enrollment.intent);check('EnrollFinish',v.examples.enrollFinish);check('EnrollFinishReply',v.examples.enrollReply);
 check('InviteCreate',v.examples.create);check('ApprovalChallenge',v.examples.challenge);check('ApprovalIntent',v.approval.intent);check('ApprovalComplete',v.examples.complete);
});
test('no requested roles, unknown nested keys or missing key bindings',referenceOnly,()=>{
 deny('InviteCreate',{...v.examples.create,super:true});deny('EnrollBegin',{...v.begin.body,requestedRole:'super'});
 deny('EnrollBegin',{...v.begin.body,approvalKey:{...v.begin.body.approvalKey,faceID:true}});
 const b=structuredClone(v.begin.body);delete b.approvalKey;deny('EnrollBegin',b);
});
test('legacy discriminator is not widened and management revision must be positive',referenceOnly,()=>{
 deny('EnrollBegin',{...v.begin.body,kind:'device-key'});deny('InviteCreate',{...v.examples.create,grantRevision:0});
 for(const value of [-1,0.5,9007199254740992,true])deny('InviteCreate',{...v.examples.create,expectedRevision:value});
});
test('golden canonical JSON and transcripts are exact',referenceOnly,()=>{
 assert.equal(c.canonical(v.begin.body),v.begin.canonical);assert.equal(c.hash(v.begin.canonical),v.begin.bodySha256);
 assert.equal(c.canonical(v.enrollment.intent),v.enrollment.canonical);
 assert.equal(c.enrollment(v.enrollment.intent).toString('hex'),v.enrollment.deviceTranscriptHex);
 assert.equal(c.possession(v.enrollment.intent).toString('hex'),v.enrollment.possessionTranscriptHex);
 assert.equal(c.approval(v.approval.intent).toString('hex'),v.approval.transcriptHex);
 assert.equal(c.hash(c.canonical(v.approval.intent)),v.approval.intentSha256);
 assert.equal(c.readBack(v.enrollment.intent),v.enrollment.readBack);assert.equal(c.comparison(v.enrollment.readBack),v.enrollment.compareCode);
});
test('canonicalization independent of insertion order; Unicode and illegal numbers explicit',referenceOnly,()=>{
 assert.equal(c.canonical(Object.fromEntries(Object.entries(v.begin.body).reverse())),v.begin.canonical);
 assert.equal(c.canonical({z:'Zoë 🟦',a:0}),'\u007b"a":0,"z":"Zoë 🟦"}');
 for(const bad of [-0,-1,1.5,NaN,Infinity,9007199254740992,undefined,'\ud800'])assert.throws(()=>c.canonical(bad));
});
test('canonical base64url, P256 DER and pairwise distinct roles',referenceOnly,()=>{
 c.keysDistinct(v.begin.body);for(const k of ['request','device','approval'])assert.equal(c.spki(v.publics[k]).length,91);
 assert.equal(c.keyId(v.publics.approval),v.enrollment.approvalKeyId);
 assert.throws(()=>c.keysDistinct({...v.begin.body,approvalKey:{...v.begin.body.approvalKey,publicKey:v.begin.body.publicKey}}));
 assert.throws(()=>c.bytes(v.examples.complete.signature+'=',64));
 const sig=v.examples.complete.signature;const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
 const invalid=sig.slice(0,-1)+alphabet[alphabet.indexOf(sig.at(-1))+1];assert.throws(()=>c.bytes(invalid,64));
});
test('public-only golden signatures verify in each intended domain',referenceOnly,()=>{
 assert(c.verifySignature(v.publics.device,v.enrollment.signatures.device,c.enrollment(v.enrollment.intent)));
 assert(c.verifySignature(v.publics.approval,v.enrollment.signatures.approvalKeyPossession,c.possession(v.enrollment.intent)));
 assert(c.verifySignature(v.publics.approval,v.approval.signature,c.approval(v.approval.intent)));
});
test('cross-domain and key substitution refuse',referenceOnly,()=>{
 assert.equal(c.verifySignature(v.publics.approval,v.enrollment.signatures.approvalKeyPossession,c.enrollment(v.enrollment.intent)),false);
 assert.equal(c.verifySignature(v.publics.request,v.approval.signature,c.approval(v.approval.intent)),false);
 assert.equal(c.verifySignature(v.publics.device,v.approval.signature,c.approval(v.approval.intent)),false);
});
test('every actor/target binding mutation invalidates approval signature',referenceOnly,()=>{
 const paths=[['serverId'],['origin'],['storeId'],['epoch'],['generation'],['configurationSha256'],['challengeId'],['nonce'],['expiresAt'],['actor','sessionId'],['actor','credentialId'],['actor','credentialRevision'],['actor','approvalKeyId'],['actor','approvalKeyRevision'],['actor','grantRevision'],['actor','rolesRevision'],['actor','peer','nodeKey'],['target','targetId'],['target','accountRevision'],['target','remoteRevision'],['target','credentialId'],['target','readBack'],['target','invitationId'],['target','credentialRevision'],['target','approvalKeyId'],['target','displayName']];
 for(const path of paths){const x=structuredClone(v.approval.intent);let obj=x;for(const key of path.slice(0,-1))obj=obj[key];const key=path.at(-1);obj[key]=typeof obj[key]==='number'?obj[key]+1:obj[key]+'x';assert.equal(c.verifySignature(v.publics.approval,v.approval.signature,c.approval(x)),false,path.join('.'));}
});
test('enrollment key/protocol/peer substitution changes readBack and both signatures',referenceOnly,()=>{
 for(const path of [['publicKey'],['browserKey'],['approvalKey','publicKey'],['peer','nodeKey'],['targetId'],['accountRevision']]){const x=structuredClone(v.enrollment.intent);let obj=x;for(const key of path.slice(0,-1))obj=obj[key];const key=path.at(-1);obj[key]=typeof obj[key]==='number'?obj[key]+1:obj[key]+'x';assert.notEqual(c.readBack(x),v.enrollment.readBack);assert.equal(c.verifySignature(v.publics.device,v.enrollment.signatures.device,c.enrollment(x)),false);assert.equal(c.verifySignature(v.publics.approval,v.enrollment.signatures.approvalKeyPossession,c.possession(x)),false);}
});
test('time-bound operation ID round trips and has explicit time bounds',referenceOnly,()=>{
 assert.equal(c.requestId(v.requestId.at,Buffer.from(v.requestId.randomHex,'hex')),v.requestId.id);assert.equal(c.requestTime(v.requestId.id),v.requestId.at);
 for(const n of [-1,1.2,281474976710656])assert.throws(()=>c.requestId(n,Buffer.alloc(10)));
 assert.throws(()=>c.requestId(0,Buffer.alloc(9)));
});
test('fixed typed errors resolve and never expose raw diagnostics',referenceOnly,()=>{for(const [code,e]of Object.entries(read('errors.json'))){check('Error',e.body);assert.equal(e.body.code,code);assert([400,403,404,409,410,429,503].includes(e.httpStatus));deny('Error',{...e.body,stack:'diagnostic'});}});

test('legacy non-UUID store identity remains compatible',referenceOnly,()=>{check('EnrollmentIntent',{...v.enrollment.intent,storeId:'historic-store-name'});check('ApprovalIntent',{...v.approval.intent,storeId:'historic-store-name'});});
test('create result states forbid contradictory delivery or missing identities',referenceOnly,()=>{
 const base={version:1,requestId:v.requestId.id,state:'unknown',reason:'lookup-unavailable',targetId:null,invitationId:null,checkedAt:v.requestId.at,expiresAt:null,delivery:null};
 check('InviteData',base);check('InviteData',{...base,state:'pending',reason:'none'});check('InviteData',{...base,state:'not-created'});
 const prepared={...base,state:'prepared',reason:'delivery-unavailable',targetId:v.enrollment.intent.targetId,invitationId:v.enrollment.intent.invitationId,expiresAt:v.requestId.at+300000};
 check('InviteData',prepared);check('InviteData',{...prepared,reason:'expired',checkedAt:v.requestId.at+400000});
 deny('InviteData',{...prepared,reason:'none'});deny('InviteData',{...prepared,targetId:null});
 deny('InviteData',{...base,state:'person-created'});check('InviteData',{...base,state:'person-created',targetId:prepared.targetId});
 deny('InviteData',{...prepared,state:'not-created'});deny('InviteData',{...prepared,state:'pending'});
});
test('approval receipts distinguish historical approval from current validity',referenceOnly,()=>{
 const base={version:1,challengeId:v.approval.intent.challengeId,state:'pending',checkedAt:v.requestId.at,receipt:null,targetActive:null};check('ApprovalData',base);deny('ApprovalData',{...base,state:'approved'});
 const receipt={challengeId:base.challengeId,intentSha256:c.approvalIntentHash(v.approval.intent),targetId:v.approval.intent.target.targetId,credentialId:v.approval.intent.target.credentialId,approvedAt:v.requestId.at,accountRevision:1,remoteRevision:3,credentialRevision:2};
 const approved={...base,state:'approved',receipt,targetActive:false};check('ApprovalData',approved);c.checkOutcome(approved,v.approval.intent);deny('ApprovalData',{...approved,state:'unknown'});
 assert.throws(()=>c.checkOutcome({...approved,receipt:{...receipt,challengeId:v.enrollment.intent.credentialId}},v.approval.intent));
 assert.throws(()=>c.checkOutcome({...approved,receipt:{...receipt,targetId:v.approval.intent.actor.accountId}},v.approval.intent));
 assert.throws(()=>c.checkOutcome({...approved,challengeId:v.enrollment.intent.credentialId,receipt:{...receipt,challengeId:v.enrollment.intent.credentialId}},v.approval.intent));
});
test('new-operation time admission includes boundary and excludes expired replay',referenceOnly,()=>{const id=v.requestId.id,at=v.requestId.at;assert(c.newRequestTimeValid(id,at+120000));assert.equal(c.newRequestTimeValid(id,at+120001),false);assert(c.newRequestTimeValid(id,at-30000));assert.equal(c.newRequestTimeValid(id,at-30001),false);assert.equal(c.newRequestTimeValid(id,at+86400000),false);});
