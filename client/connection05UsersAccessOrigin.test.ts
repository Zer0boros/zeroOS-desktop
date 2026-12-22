/** Connection05 (X L-1): the management panel uses the selected, verified origin and never falls back to the Legacy origin. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {LEGACY_PRIVATE_ORIGIN} from '../shared/contracts/privateConnection.js';

test('X L-1: management origin is required; no Legacy fallback; missing or malformed origin refuses',async()=>{
 const {selectedManagementOrigin}=await import('../src/components/zeroos/users-access/UsersAccessPanel.js');
 assert.equal(selectedManagementOrigin('https://alpha.example.test:8443'),'https://alpha.example.test:8443');
 assert.equal(selectedManagementOrigin(LEGACY_PRIVATE_ORIGIN),LEGACY_PRIVATE_ORIGIN,'Legacy works only when it is the selected origin');
 for(const bad of [undefined,null,'','http://alpha.example.test','https://alpha.example.test/','https://alpha.example.test/x','alpha.example.test',42])assert.equal(selectedManagementOrigin(bad),null,String(bad));
 const panel=readFileSync(new URL('../src/components/zeroos/users-access/UsersAccessPanel.tsx',import.meta.url),'utf8'),workspace=readFileSync(new URL('../src/components/zeroos/users-access/UsersAccessWorkspace.tsx',import.meta.url),'utf8');
 assert.equal(panel.includes('LEGACY_PRIVATE_ORIGIN'),false,'no Legacy constant in the management panel');
 assert.match(panel,/management\?:\{context:ManagementContext;api:PersonalUsersAccessApi;origin:string;extras\?:UsersAccessExtras\}/);
 assert.doesNotMatch(workspace,/management/,'rb1c: the workspace has no management branch; HostUsersAccess passes management to the panel');
 assert.match(panel,/if\(!root\.current\|\|!selected\)return;/,'no mount without the selected origin');
});
