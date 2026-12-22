import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import postcss from 'postcss';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {SettingsDrawer,openSettingsDialog} from '../src/zer0/context/SettingsDrawer';
import {ThemeSettings} from '../src/zer0/context/ThemeSettings';
import {themeController} from '../src/zer0/theme';
import {NavigationController} from '../src/zer0/state/presentation';
import {createPresentation} from '../src/zer0/presentation';

const renderSettings=(width=1440)=>renderToStaticMarkup(React.createElement(SettingsDrawer,{
 connection:new NavigationController().getSnapshot().connection,readiness:null,loading:false,
 presentation:createPresentation(width),onClose(){},onToggleNavigation(){},onToggleContext(){},onReconnect(){},
 dictation:{phase:'idle',message:'',displaced:null,insertion:null,capability:{available:true,offline:true,providerId:'apple-speech-on-device',locale:'en-US',microphone:'authorized',speech:'denied'}},
}));

// Losing a named disclosure strands controls in an undifferentiated wall of diagnostics.
test('Settings groups real controls in six native disclosures while keeping dictation permission information expanded',()=>{
 const markup=renderSettings();
 for(const title of ['General / Presentation','ZER0','Themes','Connection / Model','Dictation','Shortcuts / About']){
  assert.ok(markup.includes(`<span class="zer0-settings-section-title">${title}</span>`),title);
 }
 assert.equal((markup.match(/<details[^>]*class="zer0-settings-group"/g)??[]).length,6);
 const dictation=markup.match(/<details[^>]*class="zer0-settings-group[^>]*data-section="dictation"[^>]*>[\s\S]*?(?=<details[^>]*data-section="shortcuts")/)?.[0];
 assert.ok(dictation);assert.match(dictation.split('>')[0],/open=""/);
 for(const fact of ['Microphone permission','Speech permission','authorized','denied','Click the microphone','repeat to finish'])assert.ok(dictation.includes(fact),fact);
 for(const fact of ['Connection diagnostics','Runtime and qualification details','Privacy and capture limits','Theme compatibility','Native app shortcuts','Closing and quitting'])assert.ok(markup.includes(fact),fact);
 assert.doesNotMatch(markup,/installed lifecycle qualification remain pending|planned later/i);
 assert.match(markup,/Quit closes only ZER0/);
 assert.match(markup,/<dialog[^>]*aria-labelledby="zer0-settings-title"/);
 assert.match(markup,/<button[^>]*autofocus=""[^>]*>Close Settings<\/button>/);
 assert.doesNotMatch(markup,/role="tab"|role="tablist"|tabindex="[1-9]/);
});

// A duplicate checked radio or stale preview after a mode/appearance switch misrepresents the selected preference.
test('appearance swatches expose all eleven native radio choices and follow both selected modes immediately',()=>{
 const original=themeController.getSnapshot().preference;
 try{
  for(const [mode,accent] of [['dark','#2f62ff'],['light','#2454e6']] as const){
   themeController.select({version:1,mode,appearance:'grok'});
   const markup=renderToStaticMarkup(React.createElement(ThemeSettings));
   assert.match(markup,/<fieldset[^>]*>[\s\S]*?<legend>Appearance<\/legend>/);
   const inputs=markup.match(/<input\b[^>]*>/g)??[];
   const appearances=inputs.filter(input=>input.includes('name="zer0-appearance"'));
   assert.equal(appearances.length,11);
   assert.ok(appearances.every(input=>input.includes('type="radio"')));
   assert.equal(appearances.filter(input=>input.includes('checked=""')).length,1);
   assert.match(appearances.find(input=>input.includes('checked=""'))!,/value="grok"/);
   assert.match(inputs.find(input=>input.includes(`value="${mode}"`))!,/checked=""/);
   assert.match(markup,new RegExp(`--zer0-swatch-accent:${accent}`));
   assert.match(markup,/aria-hidden="true"/);
   assert.doesNotMatch(markup,/<select|tabindex="-1"|role="button"/);
  }
 }finally{themeController.select(original);}
});

// Presentation controls must still describe their real layout action at supported widths.
test('organized Settings retains the correct navigation/context controls at 1440, 1240 and 1080 widths',()=>{
 for(const width of [1440,1240,1080]){
  const markup=renderSettings(width);
  assert.ok(markup.includes(width===1080?'Open navigation':'Collapse navigation'));
  assert.ok(markup.includes(width===1080?'Open context rail':'Show context rail'),'Codex pass: the Review rail starts closed at every width');
  assert.ok(markup.includes('Reconnect and refresh reads'));
  assert.ok(markup.includes('ZER0 Coding qualification pending — this computer'));
 }
});

test('Settings retains modal opener restoration and fallback after disclosure redesign',()=>{
 const events:string[]=[];
 const dialog={showModal(){events.push('modal');}};
 const opener={isConnected:true,focus(){events.push('opener');}};
 const cleanup=openSettingsDialog(dialog,opener,()=>events.push('stage'));
 assert.deepEqual(events,['modal']);cleanup();assert.deepEqual(events,['modal','opener']);
 opener.isConnected=false;openSettingsDialog(dialog,opener,()=>events.push('stage'))();
 assert.deepEqual(events,['modal','opener','modal','stage']);
 openSettingsDialog(dialog,null,()=>events.push('stage'))();assert.equal(events.at(-1),'stage');
});

test('keyboard focus for clipped Settings disclosures is painted inside the card',()=>{
 const css=postcss.parse(fs.readFileSync(new URL('../src/zer0/styles.css',import.meta.url),'utf8'));
 let outline='';let offset='';let clipping='';
 css.walkRules(rule=>{
  if(rule.selector==='.zer0-shell :focus-visible')rule.walkDecls('outline',d=>{outline=d.value;});
  if(rule.selector==='.zer0-settings-group > summary:focus-visible')rule.walkDecls('outline-offset',d=>{offset=d.value;});
  if(rule.selector==='.zer0-settings .zer0-settings-group')rule.walkDecls('overflow',d=>{clipping=d.value;});
 });
 assert.equal(clipping,'hidden');assert.ok(outline.includes('solid var(--zer0-accent-text)'));
 assert.ok(Number.parseFloat(offset)+Number.parseFloat(outline)<=0,'Summary ring must remain inside the clipping ancestor');
});
