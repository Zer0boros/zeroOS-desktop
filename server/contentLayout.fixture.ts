// TEST ONLY: synthetic roots; no product importer.
import fs from 'node:fs/promises';
import path from 'node:path';
import {partitionFixture} from './contentPartition.fixture.js';
export async function fullFixture(t:Parameters<typeof partitionFixture>[0]){
 const f=await partitionFixture(t);
 await seedLocalStores(f.root,f.personal);
 const captureIdentity=async(work:()=>Promise<void>)=>{const gate=await f.runtime.beginBackupCapture(f.root);try{await gate.wait(work());}finally{gate.release();}};
 return {...f,captureIdentity};
}

/** Complete only the synthetic local stores; optionally preserve actual page-saved Personal bytes. */
export async function seedLocalStores(root:string,personal:string,preservePersonal=false){
 for(const name of ['assets','biovault','coding','continuity','conversations','deployment','knowledge','library','memory','permissions','projects','models'])await fs.mkdir(path.join(root,name));
 if(!preservePersonal)await fs.mkdir(path.join(personal,'projects'));
 const json=async(n:string,v:unknown)=>fs.writeFile(path.join(root,n),JSON.stringify(v));
 const row=(title:string)=>({id:'same',title,createdAt:1,updatedAt:1,messages:[]});
 for(const [n,access,title]of [['conversations/admin.json','admin','Local admin'],['conversations/user.json','user','Local'],...(!preservePersonal?[[path.join(path.relative(root,personal),'conversations/user.json'),'user','Personal']]:[])])await json(n,{schemaVersion:1,revision:0,access,currentId:'same',conversations:[row(title)],savedAt:1});
 if(!preservePersonal)await json(path.join(path.relative(root,personal),'projects/index.json'),{schemaVersion:4,revision:0,projects:[],savedAt:1});
 await json('memory/memories.json',{schemaVersion:1,memories:[],savedAt:1});
 await json('permissions/store.json',{schemaVersion:1,principal:'local-owner',grants:[],savedAt:1});
 await json('coding/store.json',{schemaVersion:1,projects:[],tasks:[],savedAt:1});
 await json('deployment/store.json',{schemaVersion:1,artifacts:[],savedAt:1});
 await json('continuity/manifest.json',{schemaVersion:1,updatedAt:1,components:{conversationArchive:'../conversations/',memoryStore:'../memory/memories.json',knowledgeIndex:'../knowledge/index.json',codingTasks:'../coding/store.json',permissions:'../permissions/store.json',deployment:'../deployment/store.json',chronicle:'chronicle.json',modelLedger:'model-ledger.json',evolution:'evolution.json',provenance:'embedded in durable memory records'}});
 for(const name of ['chronicle.json','model-ledger.json','evolution.json'])await json('continuity/'+name,{schemaVersion:1,entries:[],savedAt:1});
}
