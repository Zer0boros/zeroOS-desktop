/** Delta N3: the sanitizer also withholds paths glued after ; | > < @ or a backtick, <file:///…>, and ~user/… paths,
 *  and keeps a bare product default such as "~/.zeroos" verbatim. The s29 sanitizer contract is repeated here because
 *  s29InstalledLogs.test.ts cannot load in this export (missing PROJECT_RECOVERY_MS), on base and lane alike.
 *  Routine-safe: pure function. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {sanitizeAuditMessage} from './auditMessage.js';

test('N3: paths glued after ; | > < @ or a backtick, <file:///…> and ~user/ paths are withheld',()=>{
  for(const [input,expected] of [
    ['step failed;/Users/synthetic/ZeroOS/x.json','step failed;[local path]'],
    ['pipe|/private/var/folders/a/b','pipe|[local path]'],
    ['redirect >/Users/synthetic/out.log','redirect >[local path]'],
    ['see </Users/synthetic/notes/a.txt>','see <[local path]'],
    ['see <file:///Users/synthetic/My File.txt>','see <[local path]'],
    ['worker@/Users/synthetic/models/x.bin','worker@[local path]'],
    ['ran `/Users/synthetic/bin/tool --x`','ran `[local path]'],
    ['open ~synthetic/Documents/private.txt failed','open [local path]'],
    ['open ~synthetic/x.txt','open [local path]'],
  ] as const)assert.equal(sanitizeAuditMessage(input),expected,input);
});
test('N3: a bare product default and ordinary text are kept verbatim',()=>{
  for(const kept of [
    'Installed Identity release is not selected; no ~/.zeroos default is permitted.', // server/qualification.ts:34
    'Use ~/ZeroOS or choose another folder.','a|b; c>d <e> me@host `code`','ratio 3:2, done','~ is the home sign',
    'Backup operation succeeded; artifact confirmation and verification passed.',
  ])assert.equal(sanitizeAuditMessage(kept),kept,kept);
});
test('N3: the s29 sanitizer contract is unchanged',()=>{
  for(const [message,expected] of [
    ['Critical storage passed · Configured data root is available and writable · /Users/test-owner/My Health Data','Critical storage passed · Configured data root is available and writable · [local path]'],
    ['Critical storage passed · Configured data root is available and writable · /Users/test-owner/My · Health Data','Critical storage passed · Configured data root is available and writable · [local path]'],
    ['Vision failed at /Users/test-owner/My Models/model.bin because bad','Vision failed at [local path] because bad'],
    ['Cannot open /Volumes/My Disk/private.db because the volume is unavailable','Cannot open [local path] because the volume is unavailable'],
    ['Path: /Users/test-owner/foo bar/baz.txt','Path: [local path]'],
    ['file:///Users/test-owner/My File.txt','[local path]'],
    ['Vision failed at /Users/test-owner/model.bin because secret/folder','Vision failed at [local path]'],
    ['Vision failed at "/Users/test-owner/My Models/model.bin" because bad','Vision failed at "[local path]" because bad'],
    ['Failed path=/Users/test-owner/My File.txt because bad','Failed path=[local path] because bad'],
    ['Vision failed at /Users/test-owner/My · Secret/model.bin because bad','Vision failed at [local path] because bad'],
  ] as const)assert.equal(sanitizeAuditMessage(message),expected,message);
  for(const message of ['Supervisor startup completed · zeroOS READY','Supervisor shutdown completed · zeroOS OFF · clean shutdown recorded',
    'Backup operation succeeded; artifact confirmation and verification passed.','Recovery failed · the volume is unavailable'])
    assert.equal(sanitizeAuditMessage(message),message);
});
