import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ZER0Orb} from '../src/zer0/identity/ZER0Orb';
import {dockActivity} from '../src/zer0/identity/dockActivity';

test('Concept D orb renders its white upright mark and internal diagonal without a Review badge',()=>{
 const html=renderToStaticMarkup(<ZER0Orb moving working/>);
 assert.match(html,/<ellipse[^>]*rx="92"[^>]*ry="146"/);
 assert.match(html,/<line[^>]*x1="282"[^>]*y1="344"[^>]*x2="318"[^>]*y2="284"/);
 assert.doesNotMatch(html,/Review|badge|https?:/);
});

test('Dock motion requires visible fresh activity; outstanding, stale and Review-only work cannot animate',()=>{
 const idle={visible:true,connected:true,chatActive:false,chatStale:false,codingActive:false,codingStale:false};
 assert.equal(dockActivity(idle),false);
 assert.equal(dockActivity({...idle,chatActive:true}),true);
 assert.equal(dockActivity({...idle,codingActive:true}),true);
 for(const patch of [{chatActive:true,chatStale:true},{codingActive:true,codingStale:true},{chatActive:true,connected:false},{codingActive:true,visible:false}])assert.equal(dockActivity({...idle,...patch}),false);
 assert.equal(dockActivity({...idle,chatActive:true,chatStale:true,codingActive:true}),true,'a separate fresh current Coding activity can still animate');
});

test('new artwork preserves connection gating and the existing observed work signal',()=>{
 for(const [moving,working,want] of [[false,false,false],[false,true,false],[true,false,false],[true,true,true]] as const){
  const html=renderToStaticMarkup(<ZER0Orb moving={moving} working={working}/>);
  assert.match(html,new RegExp(`data-moving="${moving}" data-working="${want}"`));
  assert.match(html,/aria-hidden="true"/);
 }
});
