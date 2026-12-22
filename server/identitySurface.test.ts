import test from 'node:test';import assert from 'node:assert/strict';import * as guard from './requestGuard.js';
import {IDENTITY_ROUTE_TABLE} from '../shared/contracts/identityRoutes.js';
test('Run24 both exact frontend Origins, fixed content cookie and every Admin route refused for ZER0',()=>{
 assert.equal(guard.validateLocalRequest({host:'127.0.0.1:8787',origin:'http://127.0.0.1:8090'},'127.0.0.1:8787').ok,true);
 for(const row of IDENTITY_ROUTE_TABLE.filter(r=>r.scope==='admin'))assert.equal(guard.surfaceRouteAllowed('http://127.0.0.1:8090',row.method,row.path),false,row.path);
 assert.equal(guard.surfaceRouteAllowed('http://127.0.0.1:8090','POST','/permissions/coding/grant'),true);
 assert.equal(guard.identityCookieName('http://127.0.0.1:8090'),'zeroos_identity_zer0');
 for(const origin of ['http://localhost:8090','http://127.0.0.1:8091','null','http://127.0.0.1:8090.evil'])assert.equal(guard.validateLocalRequest({host:'127.0.0.1:8787',origin},'127.0.0.1:8787').ok,false);
});
