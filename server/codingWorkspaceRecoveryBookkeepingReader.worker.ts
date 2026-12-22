import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [parent,file]=process.argv.slice(2);
assert.match(parent,/^\/private\/tmp\/zer0-run1[67]\./);assert.match(file,/^\/private\/tmp\/zer0-run1[67]\./);
const { parseCodingStore }=await import(pathToFileURL(path.join(parent,'server/codingAgent.ts')).href);
const store=JSON.parse(await fs.readFile(file,'utf8'));assert.throws(()=>parseCodingStore(store),/Invalid closed workspace form\/reference/);
console.log(JSON.stringify({kind:'R19_OLD_READER_REFUSAL',reason:'unsupported completion v1 fact',parent,file}));
