/** 69169 Delete user confirmation copy (Design ruling, Owner t2076u). Safe: reads source files only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const COPY='This person and their chats, images, files, projects, Memory and BioVault data will be removed completely. Backups and exports you already made are kept. This can’t be undone.';
const STALE=['Only a retired integrity record remains.','Minimal pseudonymous records remain'];
const server=path.resolve(import.meta.dirname),repo=path.dirname(server),self=path.join(server,'deleteUserCopy.test.ts');
async function files(dir:string):Promise<string[]>{
 const out:string[]=[];
 for(const e of await fs.readdir(dir,{withFileTypes:true})){if(e.name==='node_modules')continue;const p=path.join(dir,e.name);if(e.isDirectory())out.push(...await files(p));else if(e.isFile()&&p!==self)out.push(p);}
 return out;
}
test('Delete user: the whole confirmation body is the ruled copy at both sites; the other branch is unchanged',async()=>{
 const source=await fs.readFile(path.join(server,'identity.ts'),'utf8');
 const details=source.split('\n').find(l=>l.includes("const details=target.endsWith(': delete user')"));
 assert.ok(details,'details site');
 assert.ok(details!.includes(`target.endsWith(': delete user')?'${COPY}':\`Users & Access on this computer: \${target}.\`;`),'details: exact copy, other branch untouched');
 const effect=source.indexOf("const target=`${account}: delete user`,effect=effectDescriptor('identity.remote',target,");assert.ok(effect>0,'delete-user effect site');
 const next=source.slice(effect).split('\n')[1].trim();
 assert.equal(next,`'${COPY}',`,'delete-user confirmation payload: exact copy');
 assert.equal(source.split(COPY).length-1,2,'exactly the two sites');
});
test('Delete user: the web dialog uses the same copy exactly once',async()=>{
 const board=await fs.readFile(path.join(repo,'src/lib/zeroos/usersAccessBoard.ts'),'utf8');
 assert.equal(board.split(COPY).length-1,1,'usersAccessBoard.ts: exactly one site');
 assert.ok(board.includes(`text:'${COPY}',`),'askDeleteUser dialog text');
});
test('Delete user: the stale retained-records copy appears nowhere in server/, src/ or client/',async()=>{
 const hits:string[]=[];
 for(const dir of ['server','src','client'])for(const p of await files(path.join(repo,dir))){const text=await fs.readFile(p,'utf8');for(const old of STALE)if(text.includes(old))hits.push(path.relative(repo,p)+': '+old);}
 assert.deepEqual(hits,[]);
});
