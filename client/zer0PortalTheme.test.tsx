import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import type {Rule} from 'postcss';
import {APPEARANCES,appearanceVariables,type AppearanceName} from '../src/lib/zeroos/appearance';
import {loadCss,computedProperties,declarations} from './themeTokenTestUtils';
import {color,composite,contrast} from './zer0ThemeTestUtils';

/* Radix menus and dialogs render in a body portal, outside .zer0-shell.
   These tests hold the portal surfaces to the same theme tokens and contrast as the shell. */
const css=loadCss(new URL('../src/zer0/styles.css',import.meta.url).pathname);
const PORTALS=['.zer0-project-menu','.zer0-project-dialog','.zer0-project-overlay'];
function portalTokens(appearance:AppearanceName,mode:'dark'|'light',scope:string){
 const names=[...Object.keys(declarations(css,mode==='light')),...Object.keys(declarations(css,mode==='light',scope))];
 return computedProperties(css,mode==='light',appearanceVariables(appearance),undefined,scope,names);
}
function decls(selector:string,reduced=false){
 const values:Record<string,string>={};
 css.walkRules((rule:Rule)=>{
  if(!rule.selectors.includes(selector))return;
  const inReduced=rule.parent?.type==='atrule'&&(rule.parent as {params?:string}).params==='(prefers-reduced-motion: reduce)';
  if(rule.parent?.type==='atrule'&&!inReduced)return;
  if(inReduced!==reduced)return;
  rule.each(node=>{if(node.type==='decl')values[node.prop]=node.value;});
 });
 return values;
}

test('portal menus and dialogs receive the same theme-tinted tokens as the shell',()=>{
 for(const scope of PORTALS)for(const mode of ['dark','light'] as const){
  const surfaces=new Set(['steel','green','ember','grok'].map(id=>portalTokens(id as AppearanceName,mode,scope)['--zer0-surface']));
  assert.equal(surfaces.size,4,`${scope} ${mode} surface follows the theme`);
  const shell=portalTokens('green',mode,'.zer0-shell'),portal=portalTokens('green',mode,scope);
  for(const key of ['--zer0-surface','--zer0-raised','--zer0-border','--zer0-text','--zer0-accent-text','--zero-skin-dim'])
   assert.equal(portal[key],shell[key],`${scope} ${mode} ${key} matches the shell`);
 }
});

test('portal text stays readable on the tinted menu and dialog surfaces in every theme',()=>{
 for(const {id} of APPEARANCES)for(const mode of ['dark','light'] as const){
  const t=portalTokens(id,mode,'.zer0-project-menu');
  const bg=composite(color(t['--zer0-surface']),[0,0,0,1]);
  for(const fg of ['--zer0-text','--zer0-secondary'])assert.ok(contrast(color(t[fg]),bg)>=4.5,`${id}/${mode} ${fg} ${contrast(color(t[fg]),bg).toFixed(2)}`);
  assert.ok(contrast(color(t['--zer0-accent-text']),bg)>=3,`${id}/${mode} focus ring visible`);
 }
});

test('no ZER0 rule depends on the undefined --zero-theme-text token',()=>{
 assert.doesNotMatch(fs.readFileSync(new URL('../src/zer0/styles.css',import.meta.url),'utf8'),/var\(--zero-theme-text\)/);
});

test('menus, submenus and dialog use theme surfaces, highlight and focus instead of browser defaults',()=>{
 const menu=decls('.zer0-project-menu');
 assert.match(menu['background-color']??'',/var\(--zer0-surface\)/);
 assert.match(menu['border-color']??'',/var\(--zer0-border\)/);
 assert.match(decls('.zer0-project-menu [role=menuitem][data-highlighted]').background??'',/--zero-theme-skin-hover-1/);
 assert.match(decls('.zer0-project-menu .zer0-menu-subtrigger[data-state="open"]').background??'',/--zero-theme-skin-hover-1/);
 const dialog=decls('.zer0-project-dialog');
 assert.match(dialog['background-color']??'',/var\(--zer0-surface\)/);
 const focus=decls('.zer0-project-dialog :is(input, textarea):focus');
 assert.match(focus['border-color']??'',/var\(--zer0-accent-text\)/);
 assert.equal(focus.outline,'none','theme ring replaces the default blue outline');
 assert.match(decls('.zer0-project-dialog form button:not([type="button"])').background??'',/var\(--zer0-accent\)/,'submit is the primary action');
 const disabledPrimary=decls('.zer0-project-dialog form button:not([type="button"]):disabled');
 assert.ok(disabledPrimary.border&&disabledPrimary.color,'disabled primary keeps a visible outline and label');
 assert.match(decls('.zer0-project-menu').animation??'',/zer0-pop-in/);
 assert.match(decls('.zer0-project-menu',true).animation??'',/none/);
});

test('Projects page actions are themed buttons, with Create Project as the primary action',()=>{
 const source=fs.readFileSync(new URL('../src/zer0/navigation/ConversationProjects.tsx',import.meta.url),'utf8');
 assert.match(source,/<button className="zer0-page-action" disabled=\{blocked\} onClick=\{refresh\}>Refresh Projects and access/);
 assert.match(source,/<button type="button" className="zer0-page-action is-primary" disabled=\{blocked\} onClick=\{\(\)=>setCreateOpen\(true\)\}>Create Project/);
 assert.match(decls('.zer0-shell .zer0-page-action').background??'',/--zer0-raised|material/);
 assert.match(source,/<button className="zer0-page-action" disabled=\{blocked\|\|uncertain\|\|\(project\.sourceLinks.*?Attach approved folder/,'existing folder attachment uses the shared action');
 assert.equal(decls('.zer0-shell .zer0-page-action')['justify-self'],'start','actions size to their label');
 assert.match(decls('.zer0-shell .zer0-page-action.is-primary').background??'',/var\(--zer0-accent\)/);
 assert.match(decls('.zer0-shell .zer0-organizational-projects details > summary').border??'',/var\(--zer0-border\)/);
});
