/** Audit R2-1: the sanitizer detects path tokens by shape in one linear scan, whatever precedes them.
 *  Every case from BackendAuditor's 9b8563c probe is a row below. Routine-safe: pure function. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {sanitizeAuditMessage} from './auditMessage.js';
import {routeErrorBody} from './routeErrorResponse.js';

test('R2-1: path tokens are withheld regardless of the preceding character',()=>{
  for(const [input,expected] of [
    // auditor's probe rows
    ['failed;/Users/zz/a/b','failed;[local path]'],['x|/Users/zz/a','x|[local path]'],['<file:///Users/zz/a>','<[local path]'],
    ['at@/Users/zz/a/','at@[local path]'],['`/Users/zz/a`','`[local path]'],['~zz/Documents/x','[local path]'],['~/Documents/x','[local path]'],
    ['file://localhost/Users/zz/a/b','[local path]'],['FILE://host/share/x','[local path]'],['open //Users/zz/a/b','open [local path]'],
    ['open //server/share/x.txt','open [local path]'],
    ['open )/Users/zz/a/b','open )[local path]'],['open !/Users/zz/a','open ![local path]'],['open #/Users/zz/a','open #[local path]'],
    ['open ?/Users/zz/a','open ?[local path]'],['open &/Users/zz/a','open &[local path]'],['open \\/Users/zz/a','open \\[local path]'],
    ['open */Users/zz/a','open *[local path]'],['open +/Users/zz/a','open +[local path]'],['open ]/Users/zz/a','open ][local path]'],
    ['open }/Users/zz/a','open }[local path]'],['open $/Users/zz/a','open $[local path]'],
    ['open ./zz/a/b','open [local path]'],['open ../zz/a','open [local path]'],
    ['open /Users','open [local path]'],['open /secret.json','open [local path]'],['~/secret.json','[local path]'],
    ['open %2FUsers%2Fzz%2Fa','open [local path]'],['path=%2fprivate%2fvar','path=[local path]'],['x%2FUsers%2Fzz%2Fa','x[local path]'],
    ['path\t/Users/zz/a','path\t[local path]'],['path\u00a0/Users/zz/a','path\u00a0[local path]'],['path\u2028/Users/zz/a/b','path\u2028[local path]'],
    ['x/Users/zz/a/b','x[local path]'],['failedAt/private/var/x','failedAt[local path]'],
    // contracts kept from earlier fixes
    ['open /x.json because missing','open [local path] because missing'],['config at ~/.zeroos/config.json because missing','config at [local path] because missing'],
    ['ENOENT: open "/Users/zz/My File.txt" because bad','ENOENT: open "[local path]" because bad'],
    ['line one ok\nline two /Users/zz/a\nline three ok','line one ok\nline two [local path]\nline three ok'],
  ] as const)assert.equal(sanitizeAuditMessage(input),expected,JSON.stringify(input));
});
test('R2-1: URLs with another scheme, ratios, dates, product defaults and ordinary text are kept',()=>{
  for(const kept of [
    'see https://zeroos.home.arpa/help/a for help','HTTP://example.com/a/b/c','ws://127.0.0.1:8080/x','https://example.com/a?b=/c/d#/e',
    'ratio 3/4 done','dates 2026/11/15 and 15/11/2026','1/2/3','and/or','read/write','a/b relative','w/o notes','+/- 2','50 MB/s',
    'TCP/IP','x / y','~ is the home sign','~zz','./name alone','..',
    'Installed Identity release is not selected; no ~/.zeroos default is permitted.', // server/qualification.ts:34
    'Use ~/.zeroos.','Use ~/ZeroOS or choose another folder.','Coding task was cancelled.','100%2 done','a%2Fb',
  ])assert.equal(sanitizeAuditMessage(kept),kept,JSON.stringify(kept));
  assert.doesNotMatch(routeErrorBody(new Error('write failed)/Users/synthetic/x'),()=>undefined).error.message,/\/Users\//);
});
test('R2-1: 250k-character adversarial inputs finish in linear time (no ReDoS)',()=>{
  const N=250_000,inputs=[
    'a'.repeat(N),'/'.repeat(N),'~'.repeat(N),'.'.repeat(N),'%2F'.repeat(N/3),'1/'.repeat(N/2),'a/'.repeat(N/2),'~a'.repeat(N/2),
    './'.repeat(N/2),':/'.repeat(N/2),'x:'.repeat(N/2),'http://'.repeat(N/7),'+-.'.repeat(N/3),'~/'+'a'.repeat(N),
    ' /a'.repeat(N/3),'"/a/b"'.repeat(N/6),('a'.repeat(20)+'/').repeat(N/21)+'1',('1'.repeat(9)+'/').repeat(N/10),
  ];
  for(const input of inputs){
    const t=performance.now();sanitizeAuditMessage(input);const ms=performance.now()-t;
    assert.ok(ms<1500,`${JSON.stringify(input.slice(0,12))}… (${input.length} chars) took ${ms.toFixed(0)} ms`);
  }
});
