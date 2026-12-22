// W61 transport (Caddy 443 site). Coordinator OQ-4: Caddy proxies the AASA request to the Node route; no `respond`.
// RED until A adds PrivateTransportSettings.association. Rendering only: nothing is started, no port is bound. See w61Aasa.fixture.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {privateCaddyfile,type PrivateTransportSettings} from './privateTransport.js';
import {PORTLESS_PROFILE,PORT_PROFILE,RP} from './w61Aasa.fixture.js';

const base={socket:'/private/tmp/example/control/api.sock',caDirectory:'/private/tmp/example/tls'};
const cert={certificate:'/srv/c/leaf.pem',privateKey:'/srv/c/key.pem'};
const render=(s:Record<string,unknown>)=>privateCaddyfile(s as unknown as PrivateTransportSettings);
const sites=(text:string)=>[...text.matchAll(/^(\S+) \{$/gm)].map(m=>m[1]).filter(s=>s!=='storage');
/** The block that starts at `https://zeroos.home.arpa {`; a missing block is the expected red reason at 323ca40. */
function aasaSite(text:string){
 const start=text.indexOf(`\nhttps://${RP} {\n`);
 if(start<0)assert.fail(`W61 RED [caddy-site-absent] privateCaddyfile({association:true}) renders no https://${RP} site (sites: ${sites(text).join(', ')})`);
 const rest=text.slice(start+1);const end=rest.indexOf('\n}\n');assert.ok(end>0,'site block closes');return rest.slice(0,end+2);
}
const portSettings=(extra:Record<string,unknown>={})=>({...base,address:'192.168.7.9',authority:PORT_PROFILE(),certificate:cert,association:true,...extra});

test('W61 D13/D6 transport: the port profile with association renders a second https://zeroos.home.arpa site that proxies to the same socket',()=>{
 const text=render(portSettings());
 const site=aasaSite(text);
 assert.deepEqual(sites(text),[`https://${RP}:8443`,`https://${RP}`],'exactly the web site plus the 443 site');
 assert.match(site,/^ bind 192\.168\.7\.9$/m,'same bind');
 assert.match(site,/^ tls \/srv\/c\/leaf\.pem \/srv\/c\/key\.pem$/m,'same PEM');
 assert.match(site,new RegExp(`^ reverse_proxy unix/${base.socket.replaceAll('/','\\/')} \\{$`,'m'),'same Node socket (OQ-4 Node route)');
 for(const h of ['X-Forwarded-For','X-Forwarded-Host','X-Forwarded-Proto'])assert.match(site,new RegExp(`^  header_up -${h}$`,'m'));
 assert.doesNotMatch(site,/\brespond\b|file_server|\bredir\b|tls internal|apple-app-site-association|webcredentials|DUMMYTEAM0/,'no Caddy-rendered body, no redirect');
 assert.doesNotMatch(text,/http:\/\/|:80\b|disable_redirects/,'D6: no http listener and no redirect');
 assert.match(text,/^ admin off$/m);assert.match(text,/^ auto_https off$/m);
});

test('W61 T19 transport: strict SNI stays on globally when the 443 site exists',()=>{
 const text=render(portSettings());aasaSite(text);
 assert.match(text,/^ {2}strict_sni_host on$/m);
});

test('W61 D11 transport: the 443 site never widens the bind; a public or wildcard bind is refused',()=>{
 aasaSite(render(portSettings()));
 for(const address of ['203.0.113.10','0.0.0.0','8.8.8.8','::'])assert.throws(()=>render(portSettings({address})),/bind|IPv6/,address);
});

test('W61 portless/legacy transport: no extra site for a portless profile; legacy bytes unchanged without association',()=>{
 aasaSite(render(portSettings()));
 const portless={...base,address:'192.168.7.9',authority:PORTLESS_PROFILE(),certificate:cert};
 assert.equal(render({...portless,association:true}),render(portless),'portless profile already serves 443; no duplicate site');
 assert.deepEqual(sites(render({...portless,association:true})),[`https://${RP}`]);
 assert.equal(render({...base,address:'127.0.0.1'}),readFileSync(new URL('./fixtures/private-caddyfile.txt',import.meta.url),'utf8'),'legacy bytes');
 assert.equal(sites(render(portSettings({association:undefined}))).length,1,'port profile without association: one site');
});

test('W61 T17 transport: port 443 busy fails closed with no fallback port',{todo:'needs Caddy on this Mac and a real 443 bind; not automatable in this suite (Infra / h03)'},()=>{});
