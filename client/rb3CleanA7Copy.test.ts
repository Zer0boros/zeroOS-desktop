// RB3 delta-clean A7 (Ruling 1 naming: User, Super, Mac admin; no Owner in UI copy): the old Owner/Admin
// strings are gone from the Mac web and ZER0 client sources, and the replacement wording is the Mac admin one.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
const src=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const FILES=['src/components/zeroos/users.tsx','src/lib/zeroos/browserProof.ts','src/zer0/api/productClient.ts','src/zer0/api/connection.ts','src/lib/zeroos/usersAccessApi.ts'];
const GONE=['Owner / Admin role','Remote / multi-user','one local owner session','Owner + Admin','local Owner session','Owner review is required'];
for(const file of FILES)test(`RB3 A7: ${file} carries none of the old Owner/Admin strings`,()=>{
 const s=src(file);for(const gone of GONE)assert.equal(s.toLowerCase().includes(gone.toLowerCase()),false,`${file}: "${gone}"`);
});
test('RB3 A7: the replacement wording names the Mac admin',()=>{
 assert.match(src('src/components/zeroos/users.tsx'),/label="Mac admin roles"/);
 assert.match(src('src/components/zeroos/users.tsx'),/This Mac browser uses the Mac admin session\./);
 const entry=src('src/lib/zeroos/browserProof.ts');
 assert.match(entry,/Approve the zeroOS admin sign-in on this Mac/);
 assert.doesNotMatch(entry,/Pair zeroOS · Admin/);
 assert.match(src('src/zer0/api/productClient.ts'),/AUTHORITY_DENIED: 'A current Mac admin session is required\. Reconnect to read again\.'/);
 assert.match(src('src/zer0/api/productClient.ts'),/OWNER_REVIEW_REQUIRED: 'An explicit Mac admin review is required\.'/);
 assert.match(src('src/zer0/api/connection.ts'),/'An Admin session is required\. Reconnect first\.'/);
});
