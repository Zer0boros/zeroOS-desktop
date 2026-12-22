import assert from 'node:assert/strict';
import test from 'node:test';
import {dockActivity,dockActivitySchema,publishDockActivity,publishDockBadge,publishDockNotify,publishDockProjection} from '../src/zer0/identity/dockActivity';

test('dockActivity motion gate unchanged',()=>{
 const idle={visible:true,connected:true,chatActive:false,chatStale:false,codingActive:false,codingStale:false};
 assert.equal(dockActivity(idle),false);
 assert.equal(dockActivity({...idle,codingActive:true}),true);
});

test('v1 publish payload stays exact {version,working}',()=>{
 assert.deepEqual(dockActivitySchema.buildV1(true),{version:1,working:true});
 assert.deepEqual(dockActivitySchema.buildV1(false),{version:1,working:false});
});

test('v2 schema accepts closed badge and notify; refuses bad values',()=>{
 assert.deepEqual(dockActivitySchema.buildV2({working:true}),{version:2,working:true});
 assert.deepEqual(dockActivitySchema.buildV2({working:false,badge:0}),{version:2,working:false,badge:0});
 assert.deepEqual(dockActivitySchema.buildV2({working:true,badge:99}),{version:2,working:true,badge:99});
 assert.equal(dockActivitySchema.buildV2({working:true,badge:100}),null);
 assert.equal(dockActivitySchema.buildV2({working:true,badge:-1}),null);
 assert.equal(dockActivitySchema.buildV2({working:true,badge:1.5 as unknown as number}),null);
 assert.deepEqual(dockActivitySchema.buildV2({working:false,notify:{kind:'needs_you'}}),{version:2,working:false,notify:{kind:'needs_you'}});
 assert.deepEqual(dockActivitySchema.buildV2({working:false,notify:{kind:'ready',id:'task-1'}}),{version:2,working:false,notify:{kind:'ready',id:'task-1'}});
 assert.equal(dockActivitySchema.buildV2({working:true,notify:{kind:'working' as 'needs_you'}}),null);
 assert.equal(dockActivitySchema.buildV2({working:true,notify:{kind:'needs_you',id:'../x'}}),null);
 assert.equal(dockActivitySchema.buildV2({working:true,notify:{kind:'needs_you',id:''}}),null);
 assert.deepEqual(dockActivitySchema.notifyKinds,['needs_you','ready','failed']);
});

test('publish helpers no-op without webkit handler and do not throw',()=>{
 assert.doesNotThrow(()=>publishDockActivity(true));
 assert.doesNotThrow(()=>publishDockBadge(3,false));
 assert.doesNotThrow(()=>publishDockBadge(100,false));
 assert.doesNotThrow(()=>publishDockNotify('failed',false,'abc'));
 assert.doesNotThrow(()=>publishDockNotify('failed',false,'bad id'));
 assert.doesNotThrow(()=>publishDockProjection({working:true,badge:2,notify:{kind:'ready'}}));
});
