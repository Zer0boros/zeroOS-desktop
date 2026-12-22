import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import postcss from 'postcss';
import {execFileSync} from 'node:child_process';
import {APPEARANCES} from '../src/lib/zeroos/appearance';
import {palette,color,contrast,composite,splitCSS} from './zer0ThemeTestUtils';
import {declarations,loadCss,resolve} from './themeTokenTestUtils';
import {createPresentation,presentationReducer,visiblePanels} from '../src/zer0/presentation';

// Bounded cascade check for real principal buttons in Owner/project dialogs.
// Only normal/disabled compound selectors relevant to these existing button trees.
function principalPaint(container:string,disabled:boolean,tokens:Record<string,string>){
 const css=loadCss(new URL('../src/zer0/styles.css',import.meta.url).pathname);
 const classes=new Set(['zer0-shell',container,'zer0-principal']);
 const winners=new Map<string,{rank:number;value:string}>();
 css.walkRules(rule=>{
  const selectors=rule.selectors.filter(selector=>{
   if(selector.includes(':disabled')&&!disabled)return false;
   if(/[:[>+~]/.test(selector.replaceAll(':disabled','')))return false;
   if(![...selector.matchAll(/\.([\w-]+)/g)].every(m=>classes.has(m[1])))return false;
   const types=selector.replace(/\.[\w-]+|:disabled/g,'').trim();return types===''||types==='button';
  });
  if(!selectors.length)return;
  const rank=Math.max(...selectors.map(selector=>(selector.match(/\.[\w-]+|:disabled/g)??[]).length*10+(selector.includes('button')?1:0)));
  rule.walkDecls(d=>{if(!['background','color','opacity'].includes(d.prop))return;const prior=winners.get(d.prop);if(!prior||rank>=prior.rank)winners.set(d.prop,{rank,value:resolve(d.value,tokens)});});
 });
 return {foreground:color(winners.get('color')!.value.replace(/\s*!important$/,'')),background:color(winners.get('background')!.value),opacity:Number(winners.get('opacity')?.value??1)};
}
test('actual disabled confirmation buttons remain legible in all appearances and modes',()=>{
 for(const {id} of APPEARANCES)for(const mode of ['dark','light'] as const){
  const {tokens}=palette(id,mode);
  for(const container of ['zer0-project-review','zer0-owner-review']){
   const paint=principalPaint(container,true,tokens);
   assert.ok(contrast(paint.foreground,paint.background)>=4.5,`${container}/${id}/${mode}: ${contrast(paint.foreground,paint.background)}`);
   assert.equal(paint.opacity,1);
  }
 }
});

for(const {id} of APPEARANCES)for(const mode of ['dark','light'] as const)test(`${id}/${mode} keeps readable material, selected, disabled and filled controls`,()=>{
 const {tokens,colors:c}=palette(id,mode);const surfaces=[c.bg,c.surface,c.raised];
 const material=tokens['--zero-theme-material-body'];assert.ok(material.startsWith('linear-gradient('));
 const endpoints=splitCSS(material.slice(16,-1)).map(color);
 for(const endpoint of endpoints)surfaces.push(composite(endpoint,c.surface));
 surfaces.push(composite(color(tokens['--zer0-owner-material']),c.surface));
 const composer=tokens['--zer0-composer-material'];
 for(const endpoint of splitCSS(composer.slice(16,-1)).slice(1))surfaces.push(composite(color(endpoint),c.surface));
 for(const token of ['--zero-theme-skin-active','--zero-theme-skin-hover-1','--zero-theme-skin-hover-2'])surfaces.push(composite(color(tokens[token]),c.surface));
 for(const fg of ['text','secondary','accent-text','success','warning','failure'])for(const bg of surfaces)assert.ok(contrast(c[fg],bg)>=4.5,`${fg} ratio=${contrast(c[fg],bg).toFixed(3)}`);
 assert.ok(contrast(c['control-ink'],c.accent)>=4.5,'Filled control ink');
 for(const bg of surfaces)assert.ok(contrast(c['accent-text'],bg)>=3,'Focus visible');
});

test('reference alignment preserves native titlebar geometry and reduced-motion protection',()=>{
 const current=fs.readFileSync(new URL('../src/zer0/styles.css',import.meta.url),'utf8');
 const baseline=execFileSync('git',['show','8e302840370e092727b0b685afad25cbdf5904e5:src/zer0/styles.css'],{encoding:'utf8'});
 const protectedRules=(css:string)=>{const result:string[]=[];postcss.parse(css).walkDecls(d=>{
  if(d.parent?.type!=='rule')return;
  const parents:string[]=[];for(let p=d.parent.parent;p&&p.type!=='root';p=p.parent)if(p.type==='atrule')parents.push(p.name+' '+p.params);
  if(!d.parent.selector.includes('.zer0-chrome')&&!parents.some(p=>p.includes('prefers-reduced-motion')))return;
  if(d.parent.selector === '.zer0-chrome-brand strong')return;
  if(d.parent.selector.includes('data-zer0-native-chrome')&&d.prop==='padding')return; // Dedicated drag geometry fixture checks the updated native layout.
  result.push([...parents.reverse(),d.parent.selector,d.prop,d.value].join('|'));
 });return result;};
 const imported=loadCss(new URL('../src/zer0/styles.css',import.meta.url).pathname);
 for(const light of [false,true]){
   const tokens=declarations(imported,light);
   const actual = new Set(protectedRules(current).map(rule=>rule.includes('var(--zs-topbar-h)') ? resolve(rule,tokens) : rule));
   for(const original of protectedRules(baseline)) assert.ok(actual.has(original), `Native geometry/reduced-motion rule preserved: ${original}`);
 }
});

test('actual responsive CSS leaves a readable chat column when the Review rail is open at 1.5×',()=>{
 const css=postcss.parse(fs.readFileSync(new URL('../src/zer0/styles.css',import.meta.url),'utf8'));
 // Bounded source evaluator for these exact layout selectors and width queries.
 // It measures the CSS contract, not browser pixels or intrinsic content layout.
 for(const width of [1440,1240,1080]){
  // Codex pass: the Review rail starts closed; measure the stage with it open (the review layout).
  const opened=presentationReducer(createPresentation(width),{type:'toggle-context'}),panels={...visiblePanels(opened),context:opened.layout==='desktop'&&visiblePanels(opened).context};
  const selectors=new Set(['.zer0-shell','.zer0-body','.zer0-stage',`.zer0-shell[data-navigation="${panels.navigation}"]`]);
  if(!panels.context)selectors.add('.zer0-shell[data-context="hidden"] .zer0-body');
  const props:Record<string,string>={};
  css.walkRules(rule=>{
   if(!rule.selectors.some(s=>selectors.has(s)))return;
   for(let p=rule.parent;p&&p.type!=='root';p=p.parent)if(p.type==='atrule'){
    if(p.name!=='media'||!/^(\((?:min|max)-width: \d+px\))$/.test(p.params))return;
    const [,bound,value]=p.params.match(/(min|max)-width: (\d+)px/)!;
    if(bound==='min'?width<Number(value):width>Number(value))return;
   }
   rule.walkDecls(d=>{
    if(rule.selectors.includes('.zer0-stage')&&d.prop==='padding'){const parts=d.value.split(' ');props['stage-inline-padding']=parts[1]??parts[0];}
    if(rule.selectors.includes('.zer0-stage')&&d.prop==='padding-inline')props['stage-inline-padding']=d.value;
    if(d.prop.startsWith('--zer0-'))props[d.prop]=d.value;
    if(!rule.selectors.includes('.zer0-stage')&&['gap','padding-right','grid-template-columns'].includes(d.prop))props[d.prop]=d.value;
   });
  });
  const px=(key:string)=>Number.parseFloat(props[key]);
  // Codex pass (fix b69188): the open Review rail is minmax(0, 1.5fr), so the chat column is 2/5 of the leftover row.
  const leftover=width-px('--zer0-nav-width')-px('gap')*(panels.context?2:1)-px('padding-right')-2*px('stage-inline-padding');
  const usable=panels.context?leftover*2/5:leftover;
  assert.ok(usable>=360,`${width}: usable stage ${usable}px`);
  assert.equal(usable,width===1440?1084*2/5:width===1240?940*2/5:952);
  if(width===1080){assert.equal(panels.navigation,'compact');assert.equal(panels.context,false);assert.equal(px('--zer0-nav-width'),64);assert.equal(props['grid-template-columns'],'var(--zer0-nav-width) minmax(0, 1fr)');}
  if(width===1440)assert.match(props['grid-template-columns']??'',/minmax\(0, 1\.5fr\)/);
 }
});
