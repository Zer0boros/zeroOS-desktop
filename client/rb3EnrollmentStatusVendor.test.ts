// RB3 delta5 (Helper2 FINAL contract, steering 01:43): shared/contracts/enrollmentStatus.ts is NOT on the builder base
// (integration rb3 11e0ef2). It is a VENDORED copy, byte-identical to Helper2's blob 43a8b9a0 at the source of record,
// branch helper2-rb3-d7-r2 HEAD 2bc0497f (read with git show, not merged; first in e386d1d on helper2-rb3-d7). Delta5 (4)
// first vendored the delta 6 blob c0b59205 (991c30f); d6 -> d7 is comments only. Not edited here.
// Helper1 r3 48c5853 (F-5) rewrote the reply COMMENT in the same file (blob 98347fd8); its code is identical. So the file must
// be one of those two exact blobs (any other byte change fails), and its comment-free code must equal the pinned code hash
// (any code change fails, whichever blob). On a Helper1 r3 tree patch 0038's add conflicts (add/add): keep the tree's file;
// 0042 then conflicts the same way: keep the tree's file again.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import * as contract from '../shared/contracts/enrollmentStatus.ts';

/** git blob -> sha256 of the only accepted bytes. */
const KNOWN:Record<string,string>={
 '43a8b9a0694e7441bc2a15e3331e669b90cb8ef1':'a01dfe30603452ec32f5637242fe91b0e6fd3180a7cde4a1ec6cbc11c760feb9', // Helper2 d7-r2 2bc0497f (= e386d1d, = Helper1 r3 475559a)
 '98347fd80cb91cd444ecbb5bc36b8cabc2894aa9':'45f1bce0131590deeca449540c7004f0909c955fbe063fd100c1a2038ce92432', // Helper1 r3 48c5853 (comments only)
};
const HELPER2_BLOB='43a8b9a0694e7441bc2a15e3331e669b90cb8ef1';
/** sha256 of the file printed by TypeScript with comments removed: the same for d6 c0b59205, d7 43a8b9a0 and r3 98347fd8. */
const CODE_SHA256='0f24fa6d525d5afcee1182793f614f821b473fc22cb0c0f60379015622388531';
const codeSha=(text:string)=>createHash('sha256').update(ts.createPrinter({removeComments:true}).printFile(ts.createSourceFile('x.ts',text,ts.ScriptTarget.Latest,false,ts.ScriptKind.TS))).digest('hex');
test('delta5 vendor: shared/contracts/enrollmentStatus.ts is exactly Helper2 d7-r2 2bc0497f (or Helper1 r3 48c5853, comments only), and its code is the pinned code',async()=>{
 const bytes=await fs.readFile(new URL('../shared/contracts/enrollmentStatus.ts',import.meta.url));
 const blob=createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
 assert.ok(Object.hasOwn(KNOWN,blob),`unknown blob ${blob}: re-vendor from Helper2 and re-pin, do not edit`);
 assert.equal(createHash('sha256').update(bytes).digest('hex'),KNOWN[blob]);
 assert.equal(codeSha(bytes.toString('utf8')),CODE_SHA256,'the code (comments removed) is unchanged');
 assert.ok(HELPER2_BLOB in KNOWN);
 assert.doesNotMatch(bytes.toString('utf8'),/^\s*(?:import|export\s+\*|export\s+\{[^}]*\}\s+from)\b|\bimport\(|\brequire\(|\bprocess\.|node:/m,'import-free (no import statements), browser-safe');
});
test('delta5 vendor: the contract values the phone relies on',()=>{
 assert.equal(contract.ENROLLMENT_STATUS_PATH,'/enrollment/status');
 assert.equal(contract.ENROLLMENT_STATUS_HEADER,'x-zeroos-enrollment');
 assert.equal(contract.ENROLLMENT_STATUS_POLL_MS,5000);
 assert.deepEqual([...contract.ENROLLMENT_STATUS_BACKOFF_MS],[5000,10000,20000,30000]);
 assert.equal(contract.enrollmentStatusMessage('https://o',{credentialId:'c',browserKey:'k',at:1,nonce:'n'}),
  ['zeroos-enrollment-status-v1','GET','https://o/enrollment/status','c','k','1','n'].join('\n'));
});
