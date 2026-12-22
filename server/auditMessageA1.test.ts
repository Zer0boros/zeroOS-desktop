/** Audit A1: the F9 sanitizer also withholds a path glued to ':' or ',' and home-relative '~/' paths.
 *  Routine-safe: pure function. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {sanitizeAuditMessage} from './auditMessage.js';
import {routeErrorBody} from './routeErrorResponse.js';

test('A1: paths after a colon or comma and ~/ paths are withheld; ordinary text and URLs stay',()=>{
  for(const [input,expected] of [
    ['failed at:/Users/synthetic/ZeroOS/coding/store.json','failed at:[local path]'],
    ['copy failed,/private/var/folders/x/y.tmp','copy failed,[local path]'],
    ['open ~/ZeroOS/identity/store.json failed','open [local path]'],
    ['config at ~/.zeroos/config.json because missing','config at [local path] because missing'],
    ["ENOENT: no such file or directory, open '~/ZeroOS/x.json'","ENOENT: no such file or directory, open '[local path]'"],
    ['(~/Library/Application Support/zeroOS)','([local path]'],
  ] as const)assert.equal(sanitizeAuditMessage(input),expected,input);
  for(const kept of ['Coding task was cancelled.','ratio 3:2, done','see https://zeroos.home.arpa/help/a for help','~ is the home sign','a/b relative'])
    assert.equal(sanitizeAuditMessage(kept),kept,kept);
  assert.doesNotMatch(routeErrorBody(new Error('write failed at:/Users/synthetic/x/y'),()=>undefined).error.message,/\/Users\//);
});
