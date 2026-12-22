// Connection09 W61 (A): the Python host-profile reader (scripts/private_connection.py, used by restore promotion and the
// Connection04/05 twins) must accept exactly the stored associatedApps slots the TS stored reader accepts, and refuse the rest.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {parsePrivateConnection} from '../shared/contracts/privateConnection.js';
import {DUMMY,storedProfile} from './w61Aasa.fixture.js';

const py=(fn:'profile'|'configuration',values:unknown[])=>JSON.parse(execFileSync('/usr/bin/python3',['-B','-c',`import sys,json\nsys.path.insert(0,'scripts')\nimport private_connection as p\nout=[]\nfor v in json.loads(sys.stdin.read()):\n try:\n  p.${fn}(v);out.append('ok')\n except (ValueError,TypeError,KeyError,AttributeError):\n  out.append('refused')\nprint(json.dumps(out))`],{input:JSON.stringify(values),encoding:'utf8'})) as string[];
const ts=(v:unknown)=>{try{parsePrivateConnection(v,true);return 'ok';}catch{return 'refused';}};
const eight=Array.from({length:8},(_,i)=>`${DUMMY}${i+1}`);
const SLOTS:[string,unknown,'ok'|'refused'][]=[
 ['no slot',undefined,'ok'],['dummy',{webcredentials:[DUMMY]},'ok'],['two in order',{webcredentials:['ZZZZZZZZZ9.local.zeroos.phone',DUMMY]},'ok'],['eight',{webcredentials:eight},'ok'],
 ['160 chars',{webcredentials:[`DUMMYTEAM0.a.${'b'.repeat(147)}`]},'ok'],['161 chars',{webcredentials:[`DUMMYTEAM0.a.${'b'.repeat(148)}`]},'refused'],
 ['nine',{webcredentials:[...eight,`${DUMMY}9`]},'refused'],['empty',{webcredentials:[]},'refused'],['duplicate',{webcredentials:[DUMMY,DUMMY]},'refused'],
 ['team 9',{webcredentials:['DUMMYTEAM.local.zeroos.phone']},'refused'],['team 11',{webcredentials:['DUMMYTEAM00.local.zeroos.phone']},'refused'],
 ['lowercase team',{webcredentials:['dummyteam0.local.zeroos.phone']},'refused'],['bare TEAMID.bundle',{webcredentials:['DUMMYTEAM0.phone']},'refused'],
 ['short TEAMID',{webcredentials:['TEAMID.bundle']},'refused'],['wildcard',{webcredentials:['DUMMYTEAM0.*']},'refused'],['space',{webcredentials:['DUMMYTEAM0.local.zeroos .phone']},'refused'],
 ['trailing newline',{webcredentials:[DUMMY+'\n']},'refused'],['unicode digit',{webcredentials:['DUMMYTEAM0.local.zeroos.phone٣']},'refused'],
 ['non-string',{webcredentials:[42]},'refused'],['not array',{webcredentials:DUMMY},'refused'],['applinks',{webcredentials:[DUMMY],applinks:[DUMMY]},'refused'],
 ['unknown key',{webcredentials:[DUMMY],comment:'x'},'refused'],['served shape',{webcredentials:{apps:[DUMMY]}},'refused'],['null',null,'refused'],['array',[DUMMY],'refused'],['string',DUMMY,'refused'],
];
test('W61 Python reader twin: stored associatedApps slot accepted/refused exactly as the TS stored reader',()=>{
 const values=SLOTS.map(([,slot])=>slot===undefined?storedProfile(undefined):{...storedProfile(undefined),associatedApps:slot});
 const tsOut=values.map(ts),pyOut=py('profile',values);
 for(const [i,[label,,expected]] of SLOTS.entries()){assert.equal(tsOut[i],expected,`TS ${label}`);assert.equal(pyOut[i],expected,`Python ${label}`);}
 const configs=values.map(v=>({dataRoot:'/srv/zeroos-lab/data',layoutVersion:2,privateConnection:v}));
 assert.deepEqual(py('configuration',configs),SLOTS.map(([,,e])=>e),'selected configuration reader agrees');
});

// Connection09 r1 (X review I6, mutants X21/X22): a refusal must be the reader's own ValueError (a clean refusal), never an
// incidental TypeError from len()/re on a non-string; and the top-level profile key set stays closed with or without the slot.
const pyStrict=(fn:'profile'|'configuration',values:unknown[])=>JSON.parse(execFileSync('/usr/bin/python3',['-B','-c',`import sys,json\nsys.path.insert(0,'scripts')\nimport private_connection as p\nout=[]\nfor v in json.loads(sys.stdin.read()):\n try:\n  p.${fn}(v);out.append('ok')\n except ValueError:\n  out.append('refused')\n except Exception as e:\n  out.append('crash:'+type(e).__name__)\nprint(json.dumps(out))`],{input:JSON.stringify(values),encoding:'utf8'})) as string[];
test('W61 r1 Python reader: non-string webcredentials entries refuse with ValueError (no TypeError crash), TS agrees',()=>{
 const entries:unknown[][]=[[42],[null],[['x']],[{a:1}],[true],[DUMMY,42],[1.5]];
 const values=entries.map(webcredentials=>({...storedProfile(undefined),associatedApps:{webcredentials}}));
 assert.deepEqual(pyStrict('profile',values),entries.map(()=>'refused'));
 assert.deepEqual(values.map(ts),entries.map(()=>'refused'));
 assert.deepEqual(pyStrict('configuration',values.map(v=>({dataRoot:'/srv/zeroos-lab/data',layoutVersion:2,privateConnection:v}))),entries.map(()=>'refused'));
});
test('W61 r1 Python reader: an unknown top-level profile key is refused with and without associatedApps, TS agrees',()=>{
 const base=storedProfile(undefined) as Record<string,unknown>;
 const values=[{...base,extra:'x'},{...base,associatedApps:{webcredentials:[DUMMY]},extra:'x'},{...base,associatedApps:{webcredentials:[DUMMY]},applinks:{apps:[]}},{...base,associatedApps:undefined,comment:'x'}]
  .map(v=>JSON.parse(JSON.stringify(v)));
 assert.deepEqual(pyStrict('profile',values),values.map(()=>'refused'));
 assert.deepEqual(values.map(ts),values.map(()=>'refused'));
 assert.deepEqual(pyStrict('profile',[base,{...base,associatedApps:{webcredentials:[DUMMY]}}]),['ok','ok'],'positive controls');
});
