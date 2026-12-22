/** Audit F7 remainder: no server writer names its temporary from pid + millisecond alone. Routine-safe: reads source text. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

test('pid+millisecond temporary names always carry a random suffix',async()=>{
  const dir=path.dirname(fileURLToPath(import.meta.url)),offenders:string[]=[];
  for(const name of (await fs.readdir(dir)).filter(n=>n.endsWith('.ts')&&!n.includes('.test.')&&!n.includes('.fixture.')&&!n.includes('.worker.'))){
    const text=await fs.readFile(path.join(dir,name),'utf8');
    for(const m of text.matchAll(/\.tmp-\$\{process\.pid\}-\$\{Date\.now\(\)\}(?!-\$\{randomUUID\(\)\})|"\.tmp-" \+ process\.pid \+ "-" \+ Date\.now\(\)(?! \+ "-" \+ randomUUID\(\))/g))offenders.push(name);
  }
  // restoreQualification.ts writes either the final file or one offline-tool temporary per run; it is not a concurrent writer.
  assert.deepEqual(offenders.filter(n=>n!=='restoreQualification.ts'),[]);
});
