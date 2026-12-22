// C10-I6c: every PersonalClient construction passes an origin. c07 made the origin a required
// constructor argument (fetcher=…, readonly origin:string). Omitting it is a type error (TS2554), and at
// runtime the constructor does not throw: the first request rejects with 'Personal request unavailable'.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync,statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {PersonalClient} from './personalClient.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const SCAN_DIRS=['client','personal','src'];
const sourceFiles=(dir:string):string[]=>readdirSync(dir).flatMap(name=>{
 const full=path.join(dir,name);
 if(name==='node_modules'||name.startsWith('.'))return [];
 if(statSync(full).isDirectory())return sourceFiles(full);
 return /\.(ts|tsx|mts|cts)$/.test(name)&&!name.endsWith('.d.ts')?[full]:[];
});
const isPersonalClient=(e:ts.Expression):boolean=>{
 while(ts.isParenthesizedExpression(e)||ts.isAsExpression(e)||ts.isNonNullExpression(e))e=e.expression;
 return ts.isIdentifier(e)&&e.text==='PersonalClient'||ts.isPropertyAccessExpression(e)&&e.name.text==='PersonalClient';
};
type Site={file:string;line:number;args:number;text:string};
const constructions=():Site[]=>{
 const sites:Site[]=[];
 for(const file of SCAN_DIRS.flatMap(d=>sourceFiles(path.join(root,d)))){
  const text=readFileSync(file,'utf8');
  const sf=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,file.endsWith('x')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
  const visit=(node:ts.Node)=>{
   if(ts.isNewExpression(node)&&isPersonalClient(node.expression)){
    const args=node.arguments??[];
    const spread=args.some(a=>ts.isSpreadElement(a));
    sites.push({file:path.relative(root,file),line:sf.getLineAndCharacterOfPosition(node.getStart(sf)).line+1,args:spread?-1:args.length,text:node.getText(sf).slice(0,80)});
   }
   ts.forEachChild(node,visit);
  };
  visit(sf);
 }
 return sites;
};

test('C10-I6c: no PersonalClient construction in client/personal/src source or tests omits the origin',()=>{
 const sites=constructions();
 assert.ok(sites.some(s=>s.file===path.join('personal','main.ts')),'the product construction in personal/main.ts is found');
 assert.ok(sites.filter(s=>s.file.startsWith('client'+path.sep)).length>=8,`client test constructions are found (${sites.length} total)`);
 const missing=sites.filter(s=>s.args!==2);
 assert.deepEqual(missing,[],'every new PersonalClient(...) passes exactly a fetcher (or undefined) and an origin, with no spread');
});

test('C10-I6c: constructing without an origin is a type error (TS2554)',()=>{
 const parsed=ts.parseJsonConfigFileContent(ts.readConfigFile(path.join(root,'tsconfig.json'),ts.sys.readFile).config,ts.sys,root);
 const options={...parsed.options,noEmit:true};
 const probe=path.join(root,'client','__c10I6cProbe__.ts');
 const probeText="import {PersonalClient} from './personalClient.js';\nexport const probe=new PersonalClient(async()=>new Response('{}'));\n";
 const host=ts.createCompilerHost(options);
 const getSourceFile=host.getSourceFile.bind(host),fileExists=host.fileExists.bind(host);
 host.getSourceFile=(f,lv,...rest)=>path.resolve(f)===probe?ts.createSourceFile(f,probeText,lv):getSourceFile(f,lv,...rest);
 host.fileExists=f=>path.resolve(f)===probe||fileExists(f);
 const program=ts.createProgram([probe],options,host);
 const diags=ts.getPreEmitDiagnostics(program,program.getSourceFile(probe));
 assert.deepEqual(diags.map(d=>d.code),[2554],ts.formatDiagnostics(diags,{getCanonicalFileName:f=>f,getCurrentDirectory:()=>root,getNewLine:()=>'\n'}));
});

test('C10-I6c: at runtime a client without an origin does not throw on construction but refuses every request',async()=>{
 let calls=0;
 const fetcher=(async()=>{calls++;return Response.json({ok:true,data:{}});}) as typeof fetch;
 const client=Reflect.construct(PersonalClient,[fetcher]) as PersonalClient;
 assert.equal(client.origin,undefined);
 await assert.rejects(client.call('/login/begin',{}),(e:unknown)=>e instanceof Error&&e.message==='Personal request unavailable');
 await assert.rejects(client.read('/projects'),(e:unknown)=>e instanceof Error&&e.message==='Personal request unavailable');
 assert.equal(calls,0,'no request leaves without an origin');
});
