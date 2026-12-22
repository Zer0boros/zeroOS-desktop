/** Synthetic package/root only. No service, credential helper or model execution. */
import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import {createHash} from 'node:crypto';import type test from 'node:test';
import {RequiredRootBinding} from './identitySelection.js';
import type {PersonalPreviewProfile} from './personalPreview.js';
export async function previewFixture(t:test.TestContext,personalReplies?:true){
 const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'preview-wiring-')),base=path.join(home,'zeroos-p2-preview-synthetic'),root=path.join(base,'data'),configurationDirectory=path.join(base,'.zeroos'),release=path.join(home,'release');
 t.after(()=>fs.rm(home,{recursive:true,force:true}));
 await fs.mkdir(root,{recursive:true});await fs.mkdir(configurationDirectory);await fs.mkdir(path.join(release,'personal-dist'),{recursive:true});
 await (await import('./dataRoot.js')).create(root);
 await fs.writeFile(path.join(root,'local-sentinel.txt'),'local only');
 const raw=JSON.stringify({dataRoot:root,layoutVersion:1});await fs.writeFile(path.join(configurationDirectory,'config.json'),raw);
 const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
 const assets={} as PersonalPreviewProfile['assets'];// Connection07 W66: index.html is a minimal document with exactly one </head>, where the served authority meta is inserted.
 for(const name of ['index.html','personal.js','personal.css'] as const){const bytes=name==='index.html'?'<!doctype html><html><head><title>synthetic index.html</title></head><body></body></html>':'synthetic '+name;await fs.writeFile(path.join(release,'personal-dist',name),bytes);assets[name]=hash(bytes);}
 const marker={schema:1 as const,address:'127.0.0.1',...(personalReplies?{personalReplies}:{}),productCommit:'a'.repeat(40),productTree:'b'.repeat(40),productInventorySha256:'c'.repeat(64),assets};
 const bytes=JSON.stringify(marker);await fs.writeFile(path.join(release,'personal-preview.json'),bytes);
 const r=await fs.stat(root),c=await fs.stat(path.join(configurationDirectory,'config.json'));
 const binding=new RequiredRootBinding({mode:'production-required',scope:'preview',root,home,workspaceParent:base,configurationDirectory,rootIdentity:[r.dev,r.ino],configIdentity:[c.dev,c.ino],configSha256:hash(raw),personalPreview:{...marker,markerSha256:hash(bytes),release}});
 return {home,base,root,release,binding};
}
