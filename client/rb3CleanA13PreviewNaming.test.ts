// RB3 delta-clean A13: the dev-preview harnesses (scripts/users-access-preview, scripts/identity-preview) say "Mac admin",
// never the retired product word, in anything a person sees (tray copy, session descriptions, notes, signed-in list,
// synthetic replies, fixture rows). Source reads only; no network. The retired word is written as Stud[i]o here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const read=(f:string)=>fs.readFile(new URL(f,import.meta.url),'utf8');
const RETIRED_COPY=/Stud[i]o Admin|Stud[i]o content admission|Stud[i]o \(synthetic\)|on the Stud[i]o\b/;
test('A13: the Users & Access preview tray says Mac admin',async()=>{
 const main=await read('../scripts/users-access-preview/main.tsx');
 assert.doesNotMatch(main,RETIRED_COPY);assert.match(main,/One Mac admin session on disposable data\./);
 const fixtures=await read('../scripts/users-access-preview/fixtures.ts');
 assert.doesNotMatch(fixtures,RETIRED_COPY);assert.match(fixtures,/description: "Mac admin \(synthetic\) · this Mac"/);
});
test('A13: the identity preview server names its one session Mac admin',async()=>{
 const server=await read('../scripts/identity-preview/server.ts');
 assert.doesNotMatch(server,RETIRED_COPY);
 for(const line of ["description: 'Mac admin · synthetic preview'","note('synthetic host entry: one Mac admin session')","signedIn: hostSession ? ['Mac admin'] : []",'Mac admin content admission passed'])assert.ok(server.includes(line),line);
});
