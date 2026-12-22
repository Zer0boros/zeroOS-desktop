/** 205 S8-b (docs/architecture-gates/2026-12-07-205-easy-phone-setup.md §5.7, §11): the setup-only artifact loader. On the D1
 * fresh installed shape (no stored profile) it runs the same marker, inventory, pin and executable checks as loadP3Artifacts
 * against the server-constant fixed profile, and it never opens Personal (no profile is selected, no Caddy, no sign-in). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {connectFixture} from './p3Connect.fixture.js';
import {loadP3Artifacts} from './p3Artifacts.js';
import {loadPersonalAccess,loadPersonalSelection} from './personalPreview.js';
const hash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');

test('setup-only loader runs the same marker, inventory and pin checks against the fixed profile',async t=>{
 const f=await connectFixture(t);
 // Today: no stored profile, so the ordinary loader refuses (Personal selection is null).
 await assert.rejects(loadP3Artifacts(f.binding,f.release));
 const artifacts=await loadP3Artifacts(f.binding,f.release,f.store.storeId);
 assert.ok(artifacts);
 assert.equal(artifacts.setup.path,path.join(f.release,'.zeroos-runtime/zeroos-p3-setup'));assert.equal(artifacts.setup.sha256,f.pins['zeroos-p3-setup']);
 assert.equal(artifacts.enroll?.sha256,f.pins['zeroos-p3-enroll']);
 await artifacts.assertCurrent();artifacts.assertCurrentSync();
 // A different storeId never selects anything: the fixed profile is bound to this store.
 await assert.rejects(loadP3Artifacts(f.binding,f.release,'not-this-store'));
});
test('a changed pin, marker or inventory still refuses',async t=>{
 for(const mode of ['pin','binary','marker','inventory','asset']){
  const f=await connectFixture(t);
  if(mode==='pin')await fs.writeFile(path.join(f.release,'server/p3ArtifactPins.json'),JSON.stringify({...f.pins,'zeroos-p3-setup':'a'.repeat(64)}));
  if(mode==='binary')await fs.writeFile(path.join(f.release,'.zeroos-runtime/zeroos-p3-setup'),'replacement');
  if(mode==='marker')await fs.writeFile(path.join(f.release,'personal-access.json'),JSON.stringify({changed:true}));
  if(mode==='inventory'){const changed=JSON.stringify({...f.pins,'zeroos-p3':'b'.repeat(64)});await fs.writeFile(path.join(f.release,'server/p3ArtifactPins.json'),changed);await fs.writeFile(path.join(f.release,'product-source-inventory.json'),JSON.stringify({'server/p3ArtifactPins.json':hash(changed)}));}
  if(mode==='asset')await fs.writeFile(path.join(f.release,'personal-dist/personal.js'),'changed');
  // On the installed shape the Personal access check reads the inventory first ("Personal source inventory changed."),
  // exactly as it does with a stored profile; either refusal is a refusal.
  await assert.rejects(loadP3Artifacts(f.binding,f.release,f.store.storeId),mode);
 }
 // A later change is caught by the captured recheck, exactly as for the ordinary loader.
 const f=await connectFixture(t),artifacts=(await loadP3Artifacts(f.binding,f.release,f.store.storeId))!;
 await fs.writeFile(path.join(f.release,'.zeroos-runtime/zeroos-p3-enroll'),'changed');await assert.rejects(artifacts.assertCurrent());
});
test('it never starts Caddy or enables sign-in',async t=>{
 const f=await connectFixture(t),before=(await fs.readdir(f.workspace)).sort();
 const artifacts=(await loadP3Artifacts(f.binding,f.release,f.store.storeId))!;
 assert.deepEqual(Object.keys(artifacts).sort(),['assertCurrent','assertCurrentSync','assertCustodyCurrentSync','assertFilesCurrentSync','child','enroll','helper','setup']);
 // The process selection is unchanged: Personal (the private listener, Caddy and remote sign-in) still sees no profile.
 assert.equal(loadPersonalAccess(f.binding,f.release),null);assert.equal(loadPersonalSelection(f.binding,f.release),null);
 assert.deepEqual((await fs.readdir(f.workspace)).sort(),before,'no private-control socket, CA or listener folder was made');
 assert.equal(JSON.parse(await fs.readFile(f.configFile,'utf8')).privateConnection,undefined);
});
