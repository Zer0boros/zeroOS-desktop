// RB3 T9 r4 (Auditor pre-check t9-r6pre N1; Code Reviewer r3 C1): the internal principal id is never shown on screen.
// GET /permissions/status keeps its wire value (server/permissions.ts PRINCIPAL; Server Engineer). The server has one
// principal, the local Mac admin, so the three principal rows show the role label once the status has loaded and "—"
// before. No client file reads the principal field for display, and no src/ or personal/ file holds the internal id.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {PersonalInterface} from '../personal/ui/sharedPresentation';
import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const read=(f:string)=>fs.readFileSync(path.join(ROOT,f),'utf8');
const SITES={
 'src/components/zeroos/system/Security.tsx':/<Row label="Principal" value=\{status \? "Mac admin" : "—"\} \/>/,
 'src/components/zeroos/system/Permissions.tsx':/\{status \? "Mac admin policy is loaded from the Supervisor\." : "Loading Supervisor policy…"\}/,
 'src/components/zeroos/users.tsx':/<Row label="Current principal" value=\{permission \? "Mac admin" : "—"\} \/>/,
};
test('The three principal rows show "Mac admin" (or "—" before the status loads), never the wire id',()=>{
 for(const [f,re] of Object.entries(SITES)){const s=read(f);
  assert.match(s,re,f);
  assert.doesNotMatch(s,/status\??\.principal|permission\??\.principal/,`${f} renders no raw principal`);
 }
});
const tsx=(d:string,out:string[]=[]):string[]=>{for(const e of fs.readdirSync(path.join(ROOT,d),{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())tsx(p,out);else if(/\.tsx$/.test(e.name))out.push(p);}return out;};
// The four Personal reads select identity-scoped component/pref state. Only these
// exact non-display sinks may consume them or the derived scope key.
const presentation='personal/ui/sharedPresentation.tsx';
const privateUses=[
 ['key={JSON.stringify([snapshot.context?.principal, snapshot.context?.sessionId, snapshot.context?.features, snapshot.context?.availableFeatures, snapshot.context?.toolGrantRevision, snapshot.context?.management])}', 'key="scoped"'],
 ["readAppearancePreferences(window.localStorage, s.context?.principal ?? '',", "readAppearancePreferences(window.localStorage, '',"],
 ['saveAppearancePreferences(window.localStorage, s.context.principal, next)', 'true'],
 ["identity = s.context?.principal + '\\0' + s.context?.sessionId", "scopeKey = ''"],
 // The controller scope and same-authority comparison key stay inside the hook, never in JSX/DOM.
 ["} : null,identity + ':' + s.scope + ':' + (s.context?.toolGrantRevision ?? 0),identity + ':' + (s.context?.toolGrantRevision ?? 0));", "} : null,'scope','authority');"],
 ["useChatTailScroll(bottom,identity+'\\0'+current+'\\0'+(row?.id??'')", "useChatTailScroll(bottom,''"],
 ["<PersonalLibrary key={identity + ':' + s.scope + ':' + (s.context?.toolGrantRevision??0)}",'<PersonalLibrary key={s.scope}'],
 ...['PersonalMemory','PersonalBioVault','PersonalImagine'].map(component=>["<"+component+" key={identity + ':' + s.scope}",'<'+component+' key={s.scope}']),
 ['[row?.id,identity]', '[row?.id]'], ['[identity]', '[]'], ['key={identity + current + s.scope}', 'key={current}'],
];
function unsafeReads(file:string,source:string){
 if(file===presentation){
  for(const [sink,replacement] of privateUses){
   assert.equal(source.split(sink).length,2,`one reviewed private sink: ${sink}`);
   source=source.replace(sink,replacement);
  }
 }
 const tree=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),hits:string[]=[];
 const sensitive=(s:string)=>['principal','reviewer','reviewedBy'].includes(s);
 const visit=(n:ts.Node)=>{
  if((ts.isPropertyAccessExpression(n)&&sensitive(n.name.text))||
     (ts.isElementAccessExpression(n)&&ts.isStringLiteral(n.argumentExpression)&&sensitive(n.argumentExpression.text))||
     (ts.isBindingElement(n)&&ts.isObjectBindingPattern(n.parent)&&sensitive((n.propertyName??n.name).getText(tree).replace(/^['"]|['"]$/g,'')))||
     (file===presentation&&ts.isIdentifier(n)&&n.text==='identity'))hits.push(n.getText(tree));
  ts.forEachChild(n,visit);
 };
 visit(tree);return hits;
}
test('component account reads stay in reviewed private sinks; additional display reads are refused',()=>{
 for(const file of [...tsx('src'),...tsx('personal')])assert.deepEqual(unsafeReads(file,read(file)),[],file);
 for(const leaked of ['s.context?.principal','s.context["principal"]','identity']){
  assert.ok(unsafeReads(presentation,read(presentation)+`\nconst leaked=<span>{${leaked}}</span>;`).length,leaked);
 }
 assert.ok(unsafeReads('test.tsx','const {reviewedBy: shown} = row;').length);
});
test('the rendered Personal shell exposes its display name without account or session identifiers',()=>{
 const principal='person_'+'e'.repeat(32),sessionId='s_private_scope_canary';
 for(const displayName of ['Household member',undefined]){
  const context={principal,sessionId,displayName,label:'Personal',features:{chat:true,projects:true,library:false,memory:false,imagine:false},repliesAvailable:false};
  const idle={disabled:false},snapshot={confirmed:true,context,status:'Signed in.',availability:'',rows:[],projects:[],create:idle,refresh:idle,logout:idle,projectSelect:{value:'',options:[]},projectName:{value:''},projectCreate:idle,management:null};
  const html=renderToStaticMarkup(createElement(PersonalInterface,{store:{get:()=>snapshot,subscribe:()=>()=>{},sync(){}} as never,client:{} as never,onError:()=>{}}));
  assert.ok(!html.includes(principal)&&!html.includes(sessionId));
  if(displayName)assert.ok(html.includes(displayName));
 }
});
test('The Mac admin role label is the only principal copy in the three files',()=>{
 for(const f of Object.keys(SITES)){const s=read(f);
  assert.doesNotMatch(s,/local-owner|\bowner\b/i,f);
  assert.match(s,/Mac admin/,f);
 }
});
