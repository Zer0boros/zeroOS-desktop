import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const execute=promisify(execFile),repo=fileURLToPath(new URL('..',import.meta.url));
const body='zeroOS data backup\nbackupSchemaVersion=4\nscope=ZeroOS\ncreatedAt=2026-10-30T00:00:00Z\ndataRoot=/private/tmp/synthetic\ncaptureMode=coherent-staging\nincludedRuntime=0\nruntimeExcludedByDefault=1\nmodelsExcluded=1\nsourceCheckoutExcluded=1\nlifecycleMarkerExcluded=1\nexcludedPaths=runtime/\nincludedConfiguration=1\ncontentLayoutVersion=1\n';
// Python str.splitlines boundaries; CRLF is one boundary, not two.
const separators=[['LF','\n'],['CRLF','\r\n'],['CR','\r'],['VT','\v'],['FF','\f'],['FS','\x1c'],['GS','\x1d'],['RS','\x1e'],['NEL','\x85'],['LS','\u2028'],['PS','\u2029']] as const;
const cases:Array<{name:string;bytes:Buffer;valid:boolean}>=separators.flatMap(([name,sep])=>[
 {name:`valid ${name}`,bytes:Buffer.from(body.replaceAll('\n',sep)),valid:true},
 {name:`malformed ${name}`,bytes:Buffer.from(body.replace('excludedPaths=runtime/',`excludedPaths=fragment${sep}not-a-key-value${sep}runtime/`)),valid:false},
]);
cases.push({name:'invalid UTF8',bytes:Buffer.from(body.replace('excludedPaths=runtime/','excludedPaths=runtime/\xff'),'latin1'),valid:false});
for(const [name,bytes]of [['BOM header',Buffer.concat([Buffer.from([239,187,191]),Buffer.from(body)])],...['__proto__=1','constructor=1','=1',' scope=ZeroOS','backupSchemaVersion=2','includedConfiguration=1',''].map(line=>[line,Buffer.from(body+line+'\n')])] as Array<[string,Buffer]>)cases.push({name,bytes,valid:false});
cases.push({name:'metadata byte budget',bytes:Buffer.from(body.replace('excludedPaths=runtime/','excludedPaths='+ 'x'.repeat(16*1024*1024))),valid:false});
for(const item of cases)test(`schema4 text parity: ${item.name}`,async t=>{
 const top=await fs.realpath(await fs.mkdtemp('/private/tmp/config-metadata-'));t.after(()=>fs.rm(top,{recursive:true,force:true}));
 const file=path.join(top,'BACKUP-INFO.txt');await fs.writeFile(file,item.bytes);
 const env={...process.env,HOME:top,TMPDIR:top};
 const python=()=>execute('/usr/bin/python3',['-B','-c',"import sys,os;from pathlib import Path;sys.path.insert(0,sys.argv[1]);import backup_inventory as b;p=Path(sys.argv[2]);s=b._scan(p);fd=b._root_fd(p)\ntry:b._parse_info(fd,s)\nfinally:os.close(fd)",path.join(repo,'scripts'),top],{env});
 if(item.valid)await python();else await assert.rejects(python());
 const node=()=>execute(process.execPath,['--import',path.join(repo,'node_modules/tsx/dist/loader.mjs'),path.join(repo,'scripts/qualify-zeroos-restore.ts'),'--temporary-path',path.join(top,'staged'),'--root',path.join(top,'staged/ZeroOS'),'--backup-name','synthetic','--backup-info',file,'--receipt',path.join(top,'staged/RESTORE-QUALIFICATION.json')],{cwd:repo,env});
 // The manifest is deliberately absent: accepted metadata reaches that boundary,
 // not a full qualification PASS. Refused metadata must fail before it.
 await assert.rejects(node(),error=>{const stderr=(error as Error&{stderr:string}).stderr;if(item.valid)assert.match(stderr,/MANIFEST\.sha256/);else{assert.match(stderr,/configuration-only recovery point/);assert.doesNotMatch(stderr,/MANIFEST\.sha256/);}return true;});
});
