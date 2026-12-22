import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {verifyBrowserSignature,browserPublicKey} from './identityBrowserProof.js';

// Vectors produced by native/zer0/tests/PairingKeyTests.swift with CryptoKit (the ZER0 native key store).
const fixture=JSON.parse(readFileSync(new URL('./fixtures/native-pairing-vectors.json',import.meta.url),'utf8')) as {publicKey:string;vectors:{message:string;signature:string}[]};
test('native CryptoKit P-256 pairing signatures verify with the unchanged server verifier',()=>{
 assert.ok(browserPublicKey(fixture.publicKey));
 assert.equal(fixture.vectors.length,2);
 for(const v of fixture.vectors){
  assert.equal(verifyBrowserSignature(fixture.publicKey,v.signature,v.message),true);
  assert.equal(verifyBrowserSignature(fixture.publicKey,v.signature,v.message+' '),false,'tampered message refused');
  const flipped=Buffer.from(v.signature,'base64url');flipped[10]^=1;
  assert.equal(verifyBrowserSignature(fixture.publicKey,flipped.toString('base64url'),v.message),false,'tampered signature refused');
 }
});
