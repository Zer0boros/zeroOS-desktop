// RB3 delta-clean (Helper1 r5 CONTRACT-BLOCK): the client no longer uses the removed host routes /identity/personal-preview
// and /identity/owner-management, nor the second Super flow (host users-access actions super-invite, super-cancel,
// super-block, super-unblock, recover). The only management signals left are capabilities.super and capabilities.invite.
// Source walk of src/, personal/, client/ (non-test) and scripts/, plus all of scripts/browser-qualification for owner-personal clients; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const SKIP=new Set(['node_modules','dist','build','.git','personal-dist']);
const isTest=(f:string)=>/\.test\.[cm]?[jt]sx?$|\.test\.py$/.test(f);
function walk(dir:string,out:string[]=[]):string[]{
 for(const e of fs.readdirSync(dir,{withFileTypes:true})){
  if(SKIP.has(e.name))continue;const p=path.join(dir,e.name);
  if(e.isDirectory())walk(p,out);else if(/\.(ts|tsx|js|mjs|cjs|html|py|json)$/.test(e.name)&&!isTest(e.name))out.push(p);
 }
 return out;
}
const files=()=>['src','personal','client','scripts'].flatMap(d=>walk(path.join(ROOT,d)));
const ROUTES=/\/identity\/personal-preview|\/identity\/owner-management/;
const ROUTE_API=/OWNER_MANAGEMENT_SETUP_ENDPOINT|PERSONAL_PREVIEW_ENDPOINT|contracts\/ownerManagementSetup|contracts\/personalPreview['".]|ownerManagementSetup\(|configureOwnerManagement\(/;
const SECOND_SUPER=/['"`]super-(invite|cancel|block|unblock)['"`]/;
const HOST_RECOVER=/action\s*:\s*['"`]recover['"`]/;
test('r5: no client source uses /identity/personal-preview or /identity/owner-management, or their endpoint constants',()=>{
 const hits=files().filter(f=>{const s=fs.readFileSync(f,'utf8');return ROUTES.test(s)||ROUTE_API.test(s);}).map(f=>path.relative(ROOT,f));
 assert.deepEqual(hits,[]);
});
test('r5: no client source sends the second Super flow (super-invite, super-cancel, super-block, super-unblock, recover)',()=>{
 const hits=files().filter(f=>{const s=fs.readFileSync(f,'utf8');return SECOND_SUPER.test(s)||(!f.endsWith('.py')&&HOST_RECOVER.test(s));}).map(f=>path.relative(ROOT,f));
 assert.deepEqual(hits,[]);
});
test('r5: the walk really covers the client (guards against an empty or misrooted walk)',()=>{
 const rel=files().map(f=>path.relative(ROOT,f));
 for(const must of ['src/lib/zeroos/usersAccessClient.ts','personal/ui/capabilityView.ts','client/personalClient.ts','scripts/browser-qualification/https-run.ts'])assert.ok(rel.includes(must),must);
});
test('r5: no browser-qualification script (test or non-test) builds an owner-personal client',()=>{
 const all=(dir:string,out:string[]=[]):string[]=>{for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(SKIP.has(e.name))continue;const p=path.join(dir,e.name);if(e.isDirectory())all(p,out);else if(/\.(ts|tsx|mjs|js)$/.test(e.name))out.push(p);}return out;};
 const scanned=all(path.join(ROOT,'scripts/browser-qualification'));assert.ok(scanned.some(f=>f.endsWith('users-run.ts')),'walk covers users-run.ts');
 const hits=scanned.filter(f=>/client\(\s*['"`]owner-personal['"`]\s*\)/.test(fs.readFileSync(f,'utf8'))).map(f=>path.relative(ROOT,f));
 assert.deepEqual(hits,[]);
});
