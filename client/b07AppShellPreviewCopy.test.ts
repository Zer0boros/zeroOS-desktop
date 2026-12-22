// b07 add-on: the preview-access error in AppShell names "the zeroOS app", never the web-address-like "zeroOS.app".
// rb1 removed the preview branch from AppShell (OFF goes to the ordinary shell); the no-domain-form pin stays.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const src=readFileSync(new URL('../src/components/zeroos/AppShell.tsx',import.meta.url),'utf8');
test('b07 add-on: AppShell has no "zeroOS.app" form left',()=>{
 assert.doesNotMatch(src,/zeroos\.app/i);
});
