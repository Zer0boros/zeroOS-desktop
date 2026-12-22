import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mock, test } from 'node:test';
import { rootIdentity } from './lifecycleStoreIO.js';
const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'continuity-coding-')));
let currentRoot = path.join(home, 'a');
let writeHold: ((file: string) => Promise<void>) | undefined;
let readHold: (() => Promise<void>) | undefined;
mock.module(new URL('./config.ts', import.meta.url).href, { namedExports: { readConfig: async () => ({ dataRoot: currentRoot }) } });
mock.module('node:fs/promises', { defaultExport: { ...fs, open: async (...args: Parameters<typeof fs.open>) => { await writeHold?.(String(args[0])); return fs.open(...args); }, readFile: async (...args: Parameters<typeof fs.readFile>) => {
  const result = await fs.readFile(...args);
  if (String(args[0]).endsWith('/model-ledger.json')) await readHold?.();
  return result;
} } });
const continuity = await import('./continuity.js');
const input = { role: 'coding', model: 'fixture', runtime: 'fixture' };
async function fixture() {
  const root = await fs.mkdtemp(path.join(home, 'root-'));
  await fs.mkdir(path.join(root,'continuity'));
  const file = path.join(root,'continuity/model-ledger.json');
  const bytes = JSON.stringify({schemaVersion:1,entries:[],savedAt:1});
  await fs.writeFile(file,bytes); currentRoot = root;
  return {root,file,bytes,identity:await rootIdentity(root)};
}
// Before the fix this deliberately reaches the R1 legacy path, proving the
// actual wrong-root mutation, rather than stopping on a missing symbol.
const record = async (root: Awaited<ReturnType<typeof rootIdentity>>) => {
  const bounded = (continuity as unknown as { recordModelSeenAtRoot?: (r: typeof root, i: typeof input) => Promise<void> }).recordModelSeenAtRoot;
  return bounded ? bounded(root,input) : continuity.recordModelSeen(input);
};
test('Coding ledger same-root update and unrelated legacy caller both retain ledger semantics', async () => {
  const f=await fixture(); await record(f.identity);
  assert.equal(JSON.parse(await fs.readFile(f.file,'utf8')).entries[0].model,'fixture');
  await continuity.recordModelSeen({...input,model:'legacy'});
  assert.deepEqual(JSON.parse(await fs.readFile(f.file,'utf8')).entries.map((e:{model:string})=>e.model),['legacy','fixture']);
});
test('Coding ledger refuses root switch before read without touching either root',async()=>{
  const f=await fixture(); currentRoot=await fs.mkdtemp(path.join(home,'replacement-'));
  await assert.rejects(record(f.identity),/root/i);
  assert.equal(await fs.readFile(f.file,'utf8'),f.bytes);
  assert.deepEqual(await fs.readdir(currentRoot),[]);
});
test('R1 root A read then root B before queued write aborts, mutating neither root',async()=>{
  const f=await fixture(); let entered!:()=>void, release!:()=>void;
  const reached=new Promise<void>(r=>{entered=r;});const resume=new Promise<void>(r=>{release=r;});
  readHold=async()=>{entered();await resume;};
  const pending=record(f.identity);const observed=pending.then(()=>null,error=>error);
  await reached;currentRoot=await fs.mkdtemp(path.join(home,'replacement-'));readHold=undefined;release();
  assert.ok(await observed,'root drift must reject');
  assert.equal(await fs.readFile(f.file,'utf8'),f.bytes);assert.deepEqual(await fs.readdir(currentRoot),[]);
});
test('Coding ledger refuses mismatched captured inode before mutation',async()=>{
  const f=await fixture();await assert.rejects(record({...f.identity,ino:f.identity.ino+1}),/root/i);
  assert.equal(await fs.readFile(f.file,'utf8'),f.bytes);
});

test('root switch while queued behind existing Continuity writer is checked when writer runs',async()=>{
 const f=await fixture();let entered!:()=>void,release!:()=>void;
 const waiting=new Promise<void>(r=>{entered=r;});const resume=new Promise<void>(r=>{release=r;});
 writeHold=async file=>{if(file.startsWith(f.file+'.tmp-')){writeHold=undefined;entered();await resume;}};
 const ahead=continuity.recordModelSeen({...input,model:'ahead'});await waiting;
 let readEntered!:()=>void;const readDone=new Promise<void>(r=>{readEntered=r;});readHold=async()=>{readHold=undefined;readEntered();};
 const queued=record(f.identity).then(()=>null,e=>e);await readDone;
 currentRoot=await fs.mkdtemp(path.join(home,'replacement-'));release();await ahead;
 assert.ok(await queued);assert.deepEqual(JSON.parse(await fs.readFile(f.file,'utf8')).entries.map((e:{model:string})=>e.model),['ahead']);
 assert.deepEqual(await fs.readdir(currentRoot),[]);
});
