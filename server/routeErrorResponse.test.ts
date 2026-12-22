/** Audit F9 / N1. Routine-safe: pure functions, no I/O. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {routeErrorBody} from './routeErrorResponse.js';

test('a 500 body withholds local paths but keeps the refusal meaning',()=>{
  const error=Object.assign(new Error("ENOENT: no such file or directory, open '/Users/synthetic/ZeroOS/coding/store.json'"),{code:'ENOENT'});
  const body=routeErrorBody(error,()=>undefined);
  assert.equal(body.ok,false);assert.equal(body.error.code,'internal_error');
  assert.doesNotMatch(body.error.message,/\/Users\/|ZeroOS\/coding/);assert.match(body.error.message,/ENOENT: no such file or directory, open/);
  assert.equal(routeErrorBody(new Error('Coding task was cancelled.'),()=>undefined).error.message,'Coding task was cancelled.');
  assert.equal(routeErrorBody('opaque',()=>undefined).error.message,'Internal server error');
  const long=routeErrorBody(new Error('x\u0007\n'.repeat(400)),()=>undefined).error.message;assert.ok(long.length<=300);assert.doesNotMatch(long,/[\u0000-\u001f]/);
});
test('N1: the local log line carries only the error class and a coded errno, never request bytes or paths',()=>{
  const lines:string[]=[];let parse:unknown;try{JSON.parse('my secret token=abc123 {');}catch(e){parse=e;}
  routeErrorBody(parse,l=>lines.push(l));
  routeErrorBody(Object.assign(new Error("EACCES: permission denied, open '/Users/synthetic/x'"),{code:'EACCES'}),l=>lines.push(l));
  routeErrorBody(Object.assign(new Error('weird'),{code:'not a code\nINJECT'}),l=>lines.push(l));
  assert.deepEqual(lines,['[http] unhandled_route_error class=SyntaxError code=none','[http] unhandled_route_error class=Error code=EACCES','[http] unhandled_route_error class=Error code=none']);
});
