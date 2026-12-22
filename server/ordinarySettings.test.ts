import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createOrdinarySettings, MAC_ADMIN_ONLY_SETTINGS, ORDINARY_DEFAULTS, SettingsRefusal} from './ordinarySettings.js';

async function fresh(){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'h2-settings-'));return {dir,s:createOrdinarySettings(async()=>dir)};}

test('defaults, then a Super or Mac admin edit persists with a revision check', async ()=>{
  const {dir,s}=await fresh();try{
    const v=await s.read();assert.deepEqual(v.settings,ORDINARY_DEFAULTS);assert.equal(v.revision,0);assert.deepEqual(v.editableBy,['mac-admin','super']);
    const n=await s.update({expectedRevision:0,changes:{displayName:'  Home  ',autosave:false}});
    assert.equal(n.revision,1);assert.equal(n.settings.displayName,'Home');assert.equal(n.settings.autosave,false);
    assert.deepEqual((await createOrdinarySettings(async()=>dir).read()).settings,n.settings,'stored on the server, not in the browser');
    await assert.rejects(s.update({expectedRevision:0,changes:{autosave:true}}),(e:unknown)=>e instanceof SettingsRefusal&&e.code==='ZEROOS-SETTINGS-409');
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('Mac-admin-only settings are refused by name, with nothing written', async ()=>{
  const {dir,s}=await fresh();try{
    for(const key of ['dataRoot','purge','backup','restore','recovery','network','privateConnection','security','disconnectAll'])assert.ok(MAC_ADMIN_ONLY_SETTINGS.includes(key as never),key);
    for(const key of MAC_ADMIN_ONLY_SETTINGS){
      await assert.rejects(s.update({expectedRevision:0,changes:{[key]:'x'} as never}),(e:unknown)=>e instanceof SettingsRefusal&&e.code==='ZEROOS-SETTINGS-403'&&e.status===403,key);
    }
    await assert.rejects(s.update({expectedRevision:0,changes:{autosave:true,dataRoot:'/x'} as never}),(e:unknown)=>e instanceof SettingsRefusal&&e.status===403,'one refused key refuses the whole change');
    assert.equal((await s.read()).revision,0);
    await assert.rejects(fs.access(path.join(dir,'settings','ordinary.json')));
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('unknown keys and bad values are refused', async ()=>{
  const {dir,s}=await fresh();try{
    for(const changes of [{theme:'dark'},{autosave:'yes'},{displayName:''},{displayName:'x'.repeat(81)},{workspaceName:'a\u0000b'},{}])
      await assert.rejects(s.update({expectedRevision:0,changes:changes as never}),(e:unknown)=>e instanceof SettingsRefusal&&e.status===400,JSON.stringify(changes));
    await assert.rejects(s.update({expectedRevision:0,changes:{autosave:true},extra:1} as never),(e:unknown)=>e instanceof SettingsRefusal&&e.status===400);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('review L-5: a corrupt settings file is a 503 server fault, never overwritten; stale temp files are removed on load', async ()=>{
  const {dir,s}=await fresh();
  try{
    await fs.mkdir(path.join(dir,'settings'),{recursive:true});
    const f=path.join(dir,'settings','ordinary.json');
    for(const bad of ['{"version":1,"revision":', 'null', '[1]']){
      await fs.writeFile(f,bad);
      const st=createOrdinarySettings(async()=>dir);
      for(const call of [()=>st.read(),()=>st.update({expectedRevision:0,changes:{autosave:false}})]){
        await assert.rejects(call(),(e:unknown)=>e instanceof SettingsRefusal&&e.status===503&&e.code==='ZEROOS-SETTINGS-UNREADABLE'&&e.message==='Settings could not be read on this computer.');
      }
      assert.equal(await fs.readFile(f,'utf8'),bad,'a damaged file is left for the Mac admin, not replaced with defaults');
    }
    await fs.rm(f);
    const stale=path.join(dir,'settings','ordinary.json.0123456789ab.tmp'), other=path.join(dir,'settings','notes.tmp');
    await fs.writeFile(stale,'{}');await fs.writeFile(other,'keep');
    assert.equal((await s.read()).revision,0);
    await assert.rejects(fs.stat(stale),/ENOENT/);assert.equal(await fs.readFile(other,'utf8'),'keep','only this module\'s own temp names are removed');
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
