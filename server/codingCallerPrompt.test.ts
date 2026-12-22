import test from 'node:test';
import assert from 'node:assert/strict';
import {callerProtocolFraming} from './codingCallerPrompt.js';

test('caller framing supplies complete legal JSON examples without quote workarounds',()=>{
 const examples=callerProtocolFraming.split('\n').filter(line=>line.startsWith('{'));
 assert.ok(examples.length>=3);
 for(const example of examples)assert.doesNotThrow(()=>JSON.parse(example));
 assert.ok(callerProtocolFraming.includes('zer0.caller-response'));
 assert.ok(!/backslash|unescap|structural quotes/i.test(callerProtocolFraming));
});
