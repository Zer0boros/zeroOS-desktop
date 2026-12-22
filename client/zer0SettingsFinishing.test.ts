import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ModelStatusMenu,ModelStatusDetails} from '../src/zer0/context/ModelStatusMenu';
import {SettingsDrawer} from '../src/zer0/context/SettingsDrawer';
import {NavigationController} from '../src/zer0/state/presentation';
import {createPresentation} from '../src/zer0/presentation';

const props={connection:new NavigationController().getSnapshot().connection,readiness:null,loading:false};

// A closed model disclosure must leave Escape to the containing surface.
test('model menu consumes Escape only for its open disclosure and restores summary focus',()=>{
 const element=ModelStatusMenu({...props,placement:'composer'});
 const handler=(element.props as {onKeyDown:(event:unknown)=>void}).onKeyDown;
 const events:string[]=[];
 const summary={focus(){events.push('focus');}};
 const details={open:false,querySelector(selector:string){assert.equal(selector,'summary');return summary;}};
 const event={key:'Escape',currentTarget:details,preventDefault(){events.push('prevent');},stopPropagation(){events.push('stop');}};
 handler(event);assert.deepEqual(events,[]);assert.equal(details.open,false);
 details.open=true;handler({...event,key:'Enter'});assert.deepEqual(events,[]);assert.equal(details.open,true);
 handler(event);assert.equal(details.open,false);assert.deepEqual(events,['prevent','stop','focus']);
});

test('Settings explains toggle capture and reports native permission observations',()=>{
 const markup=renderToStaticMarkup(React.createElement(SettingsDrawer,{
  ...props,presentation:createPresentation(1440),onClose(){},onToggleNavigation(){},onToggleContext(){},onReconnect(){},
  dictation:{phase:'permission-needed',message:'',displaced:null,insertion:null,capability:{available:true,offline:true,providerId:'apple-speech-on-device',locale:'en-US',microphone:'notDetermined',speech:'notDetermined'}},
 }));
 assert.equal(markup.split('ZER0 Coding qualification pending — this computer').length-1,1);
 assert.doesNotMatch(markup,/qualification pending — this Mac/);
 assert.doesNotMatch(markup,/hold to talk|microphone hold/i);
 assert.match(markup,/Click the microphone or press ⌥Space in the composer to begin; repeat to finish/);
 assert.match(markup,/Microphone permission<\/dt><dd>notDetermined/);
 assert.match(markup,/Speech permission<\/dt><dd>notDetermined/);
 assert.match(markup,/normal macOS consent|Normal macOS consent/);
});

test('model details explain unsupported effort without actionable controls',()=>{
 const model=renderToStaticMarkup(React.createElement(ModelStatusDetails,props));
 assert.match(model,/Effort<\/dt><dd>Not supplied by status API/);
 assert.match(model,/This panel shows status only/);
 assert.doesNotMatch(model,/<button|<select|<input/);
});

test('Coding qualification appears once when the runtime supplies that exact readiness reason',()=>{
 const reason='ZER0 Coding qualification pending — this computer';
 const model=renderToStaticMarkup(React.createElement(ModelStatusDetails,{...props,readiness:{eligible:false,reason,selection:null,model:'fixture'}}));
 assert.equal(model.split(reason).length-1,1);
});
