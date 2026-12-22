// b07 (1): visible copy names "the zeroOS app", never the web-address-like "zeroOS.app".
// RB3 A8 deleted the Owner management setup panel and the Personal preview API; only the Users & Access API file remains here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
const DOMAIN_FORM=/zeroos\.app/i;
const API='src/lib/zeroos/usersAccessApi.ts';
test('b07: no "zeroOS.app" form remains in the Users & Access API',()=>{
 assert.doesNotMatch(readFileSync(new URL('../'+API,import.meta.url),'utf8'),DOMAIN_FORM,API);
 assert.equal(existsSync(new URL('../src/components/zeroos/users-access/OwnerManagementSetupPanel.tsx',import.meta.url)),false);
});
