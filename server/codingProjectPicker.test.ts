import assert from 'node:assert/strict';
import {test,mock,after} from 'node:test';
import * as child from 'node:child_process';
import {promisify} from 'node:util';
const realExec=promisify(child.execFile);let failure:Error|undefined,stdout='';
const fake=Object.assign((...args:Parameters<typeof child.execFile>)=>child.execFile(...args),{[promisify.custom]:(file:string,args:string[],options:object)=>{if(file!=='/usr/bin/osascript')return realExec(file,args,options);assert.equal((options as {timeout:number}).timeout,120000);if(failure)return Promise.reject(failure);return Promise.resolve({stdout,stderr:''});}});
mock.module('node:child_process',{namedExports:{...child,execFile:fake},defaultExport:{...child,execFile:fake}});
const {coding,fixture,fs,path}=await import('./codingBuild.fixture.js');
after(async()=>coding.prepareForShutdown());
test('picker timeout command text containing script -128 is an error, never Owner Cancel',async()=>{await fixture();failure=Object.assign(new Error('Command failed: /usr/bin/osascript -e try\non error number -128\nreturn ""\nend try'),{killed:true,signal:'SIGTERM',stderr:''});await assert.rejects(coding.browseProject(),/timed out.*No folder was selected/);failure=undefined;});
test('picker permission or launch rejection cannot be inferred as Cancel from echoed script',async()=>{await fixture();failure=Object.assign(new Error('Command failed: on error number -128'),{code:'EACCES',stderr:'Permission denied'});await assert.rejects(coding.browseProject(),/could not be started.*EACCES/);failure=undefined;});
test('only successful empty picker response is Cancel and creates no registration or grant',async()=>{failure=undefined;stdout='';const f=await fixture(),files=['coding/store.json','permissions/store.json'],before=await Promise.all(files.map(p=>fs.readFile(path.join(f.root,p))));assert.deepEqual(await coding.browseProject(),{cancelled:true});for(let i=0;i<files.length;i++)assert.deepEqual(await fs.readFile(path.join(f.root,files[i])),before[i]);});
test('successful selected Git path is inspected without registering, granting or linking',async()=>{const f=await fixture();stdout=f.repo+'\n';const files=['coding/store.json','permissions/store.json'],before=await Promise.all(files.map(p=>fs.readFile(path.join(f.root,p))));const result=await coding.browseProject();assert.equal(result.cancelled,false);assert.equal(result.project?.realPath,f.repo);for(let i=0;i<files.length;i++)assert.deepEqual(await fs.readFile(path.join(f.root,files[i])),before[i]);});

test('picker diagnoses AppleScript errors using only bounded numeric metadata, never private stderr or echoed script',async()=>{
 const f=await fixture();failure=Object.assign(new Error('Command failed: on error number -128'),{code:1,signal:null,stderr:'execution error: /private/secret/project is unavailable. (-1713)\n'});
 await assert.rejects(coding.browseProject(),/AppleScript error -1713/);failure=undefined;
 const log=await fs.readFile(path.join(f.root,'coding/audit.log'),'utf8');
 assert.doesNotMatch(log,/private\/secret|execution error/);
 const event=log.trim().split('\n').map(x=>JSON.parse(x)).find(x=>x.action==='project_picker');
 assert.equal(event.outcome,'applescript-error');assert.equal(event.exitCode,1);assert.equal(event.appleScriptErrorNumber,-1713);assert.ok(event.elapsedMs>=0);
});
test('picker launch failure is distinguished from an unanswered dialog',async()=>{
 await fixture();failure=Object.assign(new Error('private launch text'),{code:'ENOENT',stderr:''});
 await assert.rejects(coding.browseProject(),/could not be started.*ENOENT/);failure=undefined;
});

test('buffer overflow or AppleScript -128 rejection is never called a timeout or a successful Cancel',async()=>{
 for(const properties of [{code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',killed:true,signal:'SIGTERM',stderr:''},{code:1,stderr:'execution error: synthetic cancellation error (-128)'}]){
  await fixture();failure=Object.assign(new Error('Command failed: on error number -128'),properties);
  await assert.rejects(coding.browseProject(),e=>{assert.doesNotMatch(String(e),/timed out|cancelled/);assert.match(String(e),/failed|AppleScript error -128/);return true;});failure=undefined;
 }
});
