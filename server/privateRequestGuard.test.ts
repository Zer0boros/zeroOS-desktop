import test from 'node:test';
import assert from 'node:assert/strict';
import {privateRequestGuard,PRIVATE_ORIGIN,PRIVATE_HOST} from './privateRequestGuard.js';
const request=(method='GET',url='/context',extra:string[]=[])=>({method,url,rawHeaders:['Host',PRIVATE_HOST,'Origin',PRIVATE_ORIGIN,...extra]});
test('private inventory admits only fixed routes, exact methods and origin',()=>{
 assert.equal(privateRequestGuard(request()).kind,'protected');
 assert.equal(privateRequestGuard({method:'GET',url:'/',rawHeaders:['Host',PRIVATE_HOST]}).kind,'static');
 for(const url of ['/bootstrap','/identity','/models','/coding','/backup','/lifecycle/start','/conversations?access=admin','/projects/../models','/%63onversations','//context','https://zeroos.home.arpa:8443/context','/context?','/context/','/projects/members?projectId=a&projectId=b'])assert.throws(()=>privateRequestGuard(request('GET',url)),url);
 for(const method of ['HEAD','OPTIONS','CONNECT','TRACE','PUT','get'])assert.throws(()=>privateRequestGuard(request(method)),method);
 for(const origin of ['null','http://zeroos.home.arpa:8443','https://localhost:8443',PRIVATE_ORIGIN+'/'])assert.throws(()=>privateRequestGuard({method:'GET',url:'/context',rawHeaders:['Host',PRIVATE_HOST,'Origin',origin]}));
 assert.equal(privateRequestGuard({method:'GET',url:'/context',rawHeaders:['Host',PRIVATE_HOST]}).kind,'protected','signed GET may omit Origin');
});
test('duplicate security headers, upgrade, body framing and local cookies refuse',()=>{
 for(const extra of [['Host',PRIVATE_HOST],['Origin',PRIVATE_ORIGIN],['Upgrade','websocket'],['Transfer-Encoding','chunked'],['Cookie','zeroos_session=local'],['X-Zeroos-Proof','x','x-zeroos-proof','y'],['Content-Length','1']])assert.throws(()=>privateRequestGuard(request('GET','/context',extra)),extra.join(','));
 for(const host of ['127.0.0.1:8443','zeroos.home.arpa','ZEROOS.home.arpa:8443','zeroos.home.arpa:8443.'])assert.throws(()=>privateRequestGuard({method:'GET',url:'/',rawHeaders:['Host',host]}));
 assert.equal(privateRequestGuard(request('GET','/context',['X-Forwarded-For','127.0.0.1'])).kind,'protected','forwarding cannot confer authority');
});
test('mutations require bounded JSON and custom header; static assets are exact',()=>{
 assert.equal(privateRequestGuard(request('POST','/login/begin',['Content-Type','application/json','X-Zeroos-Personal','1','Content-Length','20'])).kind,'auth');
 assert.throws(()=>privateRequestGuard(request('POST','/login/begin')));
 assert.throws(()=>privateRequestGuard(request('POST','/login/begin',['Content-Type','application/json','X-Zeroos-Personal','1','Content-Length','1048577'])));
 assert.throws(()=>privateRequestGuard(request('GET','/index.html')));
});
