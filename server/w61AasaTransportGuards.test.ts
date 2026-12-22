// Connection09 W61 (A): transport guards that the Helper2 transport tests leave open (mutants M08, M09, M10 survived them).
// Rendering only: nothing is started, no port is bound.
import test from 'node:test';
import assert from 'node:assert/strict';
import {privateCaddyfile,type PrivateTransportSettings} from './privateTransport.js';
import {LEGACY_PRIVATE_AUTHORITY,profileAuthority,type PrivateConnectionProfile} from '../shared/contracts/privateConnection.js';
import {PORTLESS_PROFILE,PORT_PROFILE,RP,storedProfile} from './w61Aasa.fixture.js';

const base={socket:'/srv/example/control/api.sock',caDirectory:'/srv/example/tls',address:'192.168.7.9'};
const cert={certificate:'/srv/c/leaf.pem',privateKey:'/srv/c/key.pem'};
const render=(s:Record<string,unknown>)=>privateCaddyfile(s as unknown as PrivateTransportSettings);
function block(text:string,host:string){const start=text.indexOf(`\nhttps://${host} {\n`);assert.ok(start>=0,`site ${host} present`);const rest=text.slice(start+1);return rest.slice(0,rest.indexOf('\n}\n')+2);}

test('W61 transport marker: the 443 site overwrites X-ZeroOS-Site association, the web site web; none without the second site',()=>{
 const text=render({...base,authority:PORT_PROFILE(),certificate:cert,association:true});
 const aasa=block(text,RP),web=block(text,`${RP}:8443`);
 assert.equal(aasa.match(/X-ZeroOS-Site/g)?.length,1);assert.match(aasa,/^ {2}header_up X-ZeroOS-Site association$/m,'443 site is marked association');
 assert.equal(web.match(/X-ZeroOS-Site/g)?.length,1);assert.match(web,/^ {2}header_up X-ZeroOS-Site web$/m,'web site is marked web');
 for(const s of [{...base,authority:PORTLESS_PROFILE(),certificate:cert,association:true},{...base,authority:PORT_PROFILE(),certificate:cert},{...base}])
  assert.equal(render(s).includes('X-ZeroOS-Site'),false,'no marker without a second site');
});

test('W61 transport fail closed: association needs a stored profile and exactly true',()=>{
 assert.throws(()=>render({...base,association:true}),/requires a stored profile/,'legacy (no authority)');
 assert.throws(()=>render({...base,authority:LEGACY_PRIVATE_AUTHORITY,association:true}),/requires a stored profile/,'explicit legacy authority');
 for(const v of [false,1,'true',null])assert.throws(()=>render({...base,authority:PORT_PROFILE(),certificate:cert,association:v}),/requires a stored profile/,String(v));
});

test('W61 transport collision: the second site must be exactly the RP host when the web site is <rpId>:<port>; anything else refuses',()=>{
 let sub:ReturnType<typeof profileAuthority>|undefined;
 try{sub=profileAuthority(storedProfile(undefined,`https://app.${RP}:8443`,RP) as PrivateConnectionProfile);}catch{/* contract may refuse a sub-host origin */}
 const forged=[{...PORT_PROFILE(),host:`other.example.test:8443`},{...PORT_PROFILE(),host:RP},...(sub?[sub]:[])];
 for(const authority of forged)assert.throws(()=>render({...base,authority,certificate:cert,association:true}),/(collides|authority)/i,authority.host);
 assert.equal(render({...base,authority:PORT_PROFILE(),certificate:cert,association:true}).includes(`\nhttps://${RP} {\n`),true,'control');
});
