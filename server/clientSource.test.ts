// W64 S2: pure claim-source parsing. Rate-limit grouping only; never authority (users-management gate item 5, Connection07 amendment).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {privateCaddyfile} from './privateTransport.js';
import {CLIENT_ADDR_HEADER,PROXY_MISSING,IPV6_GROUP_BY_64,normalizeClientAddress,claimSource} from './clientSource.js';
test('header name is the dedicated lowercase name and never a proof or personal header',()=>{
 assert.equal(CLIENT_ADDR_HEADER,'x-zeroos-client-addr');
 for(const other of ['x-zeroos-proof','x-zeroos-personal','x-forwarded-for','forwarded','x-real-ip'])assert.notEqual(CLIENT_ADDR_HEADER,other);
 assert.equal(PROXY_MISSING,'proxy-missing');
});
test('IPv4 is accepted as-is and IPv4-mapped IPv6 collapses to plain IPv4',()=>{
 assert.equal(normalizeClientAddress('10.0.0.2'),'10.0.0.2');
 assert.equal(normalizeClientAddress('100.64.12.3'),'100.64.12.3');
 for(const mapped of ['::ffff:10.0.0.2','::FFFF:10.0.0.2','0:0:0:0:0:ffff:10.0.0.2','::ffff:a00:2','0:0:0:0:0:ffff:0a00:0002'])assert.equal(normalizeClientAddress(mapped),'10.0.0.2',mapped);
});
test('IPv6 is canonicalised; /64 grouping exists but is inactive by default (D3)',()=>{
 assert.equal(IPV6_GROUP_BY_64,false);
 assert.equal(normalizeClientAddress('2001:DB8::1'),'2001:db8:0:0:0:0:0:1');
 assert.equal(normalizeClientAddress('2001:0db8:0000::0001'),'2001:db8:0:0:0:0:0:1');
 assert.equal(normalizeClientAddress('::1'),'0:0:0:0:0:0:0:1');
 assert.equal(normalizeClientAddress('::'),'0:0:0:0:0:0:0:0');
 assert.notEqual(normalizeClientAddress('2001:db8:1:2::a'),normalizeClientAddress('2001:db8:1:2::b'),'inactive: same /64 stays distinct');
 assert.equal(normalizeClientAddress('2001:db8:1:2::a',true),'2001:db8:1:2::/64');
 assert.equal(normalizeClientAddress('2001:db8:1:2::a',true),normalizeClientAddress('2001:db8:1:2:ffff::b',true));
 assert.notEqual(normalizeClientAddress('2001:db8:1:2::a',true),normalizeClientAddress('2001:db8:1:3::a',true));
 assert.equal(normalizeClientAddress('::ffff:10.0.0.2',true),'10.0.0.2','mapped IPv4 is never grouped as IPv6');
});
test('garbage, lists, ports, zones, padding, non-strings and over-long values are rejected',()=>{
 const bad:unknown[]=['','unknown','localhost','example.invalid',' 10.0.0.2','10.0.0.2 ','\t10.0.0.2','10.0.0.2\n','10.0.0.2\r','10.0.0.2\0',
  '10.0.0.2:443','[::1]','[::1]:443','10.0.0.2, 10.0.0.3','10.0.0.2,10.0.0.3','10.0.0.2;10.0.0.3','for=10.0.0.2','010.0.0.2','10.0.0.256','10.0.0','1::2::3',
  'fe80::1%eth0','fe80::1%1','::ffff:1.2.3.4.5','0'.repeat(46),'1:'.repeat(30)+'1','x'.repeat(5000),'10.0.0.2'.padEnd(46,' '),
  undefined,null,42,true,{},['10.0.0.2'],['10.0.0.2','10.0.0.3']];
 for(const v of bad)assert.equal(normalizeClientAddress(v),null,JSON.stringify(v));
 // Longest legitimate textual form (45 chars) is still accepted.
 const longest='ffff:ffff:ffff:ffff:ffff:ffff:255.255.255.255';assert.equal(longest.length,45);assert.equal(normalizeClientAddress(longest),'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff');
});
test('private-socket peer: a valid header groups, a missing or invalid header fails closed to proxy-missing',()=>{
 assert.equal(claimSource('private-socket',undefined,'10.0.0.2'),'addr:10.0.0.2');
 assert.equal(claimSource('private-socket',undefined,'::ffff:10.0.0.2'),'addr:10.0.0.2');
 for(const v of [undefined,'','garbage','10.0.0.2, 10.0.0.3',['10.0.0.2','10.0.0.3'],'10.0.0.2:443','x'.repeat(100)])assert.equal(claimSource('private-socket',undefined,v),PROXY_MISSING,JSON.stringify(v));
 assert.notEqual(claimSource('private-socket',undefined,'10.0.0.2'),claimSource('private-socket',undefined,'10.0.0.3'));
});
test('TCP peers never read the header: the socket address is the source even on a socket-flagged handler',()=>{
 for(const peer of ['private-socket','direct'] as const){
  assert.equal(claimSource(peer,'10.9.9.9','10.0.0.7'),'addr:10.9.9.9',peer);
  assert.equal(claimSource(peer,'::ffff:127.0.0.1','10.0.0.7'),'addr:127.0.0.1',peer);
  assert.equal(claimSource(peer,'10.9.9.9',undefined),'addr:10.9.9.9',peer);
 }
});
test('direct peer without a socket address ignores the header and fails closed (never "unknown")',()=>{
 assert.equal(claimSource('direct',undefined,'10.0.0.7'),PROXY_MISSING);
 assert.equal(claimSource('direct',undefined,undefined),PROXY_MISSING);
 assert.equal(claimSource('direct','not-an-ip','10.0.0.7'),PROXY_MISSING);
 assert.equal(claimSource('bogus' as never,undefined,'10.0.0.7'),PROXY_MISSING,'an unrecognised peer kind is treated as direct');
});
test('claim sources are namespaced so no header value can equal the fail-closed bucket',()=>{
 for(const v of ['proxy-missing','addr:10.0.0.2','unknown'])assert.equal(claimSource('private-socket',undefined,v),PROXY_MISSING);
 assert.match(claimSource('private-socket',undefined,'10.0.0.2'),/^addr:/);
});
// W64 S3 (A, Connection07): the supervised Caddy writes the grouping header; the app never reads any forwarded header.
test('S3: privateCaddyfile sets X-ZeroOS-Client-Addr {remote_host} (set, not append) inside the one reverse_proxy block and keeps the three deletes',()=>{
 const legacy={address:'127.0.0.1',socket:'/private/tmp/example/control/api.sock',caDirectory:'/private/tmp/example/tls'};
 const profile={...legacy,address:'100.64.12.3',authority:{mode:'stored-profile' as const,origin:'https://alpha.example.test:8443',rpId:'alpha.example.test',host:'alpha.example.test:8443',port:8443},certificate:{certificate:'/srv/c/leaf.pem',privateKey:'/srv/c/key.pem'}};
 const expectedProxy=['  request_buffers 1048577','  header_up -X-Forwarded-For','  header_up -X-Forwarded-Host','  header_up -X-Forwarded-Proto','  header_up X-ZeroOS-Client-Addr {remote_host}'];
 for(const [name,text] of [['legacy',privateCaddyfile(legacy)],['profile',privateCaddyfile(profile)]] as const){
  const lines=text.split('\n'),open=lines.findIndex(l=>l.startsWith(' reverse_proxy unix/')),close=lines.indexOf(' }',open);
  assert.ok(open>0&&close>open,name+': one reverse_proxy block');
  assert.deepEqual(lines.slice(open+1,close),expectedProxy,name+': exact proxy inventory (overwrite, never append; XFF/XFH/XFP deleted; no other header source)');
  assert.equal(text.match(/X-ZeroOS-Client-Addr/gi)?.length,1,name+': header written once');
  assert.doesNotMatch(text,/header_up \+|\{http\.request\.header\.|X-Real-IP|Forwarded \{/i,name+': no append and no client-header placeholder');
 }
 assert.equal(readFileSync(new URL('./fixtures/private-caddyfile.txt',import.meta.url),'utf8'),privateCaddyfile(legacy),'legacy fixture regenerated');
 assert.equal(readFileSync(new URL('./fixtures/private-caddyfile-profile.txt',import.meta.url),'utf8'),privateCaddyfile(profile),'profile fixture regenerated');
 const adapted=JSON.parse(readFileSync(new URL('./fixtures/private-caddy-adapted.json',import.meta.url),'utf8'));
 const proxies:any[]=[];const walk=(v:any)=>{if(v&&typeof v==='object'){if(v.handler==='reverse_proxy')proxies.push(v);for(const x of Object.values(v))walk(x);}};walk(adapted);
 assert.equal(proxies.length,1,'one adapted reverse_proxy');
 assert.deepEqual(proxies[0].headers,{request:{delete:['X-Forwarded-For','X-Forwarded-Host','X-Forwarded-Proto'],set:{'X-Zeroos-Client-Addr':['{http.request.remote.host}']}}},'adapted: set (overwrite) from the TCP peer; deletes kept; no add');
});
test('Connection12 pin (X W64-S2 r01 M-1): the exact header S2 trusts is the header every generated product Caddyfile overwrites from the TCP peer',()=>{
 // S2 (claimSource on the private socket) is only safe together with S3. If either side renames, drops or appends, this fails.
 const wire=CLIENT_ADDR_HEADER.split('-').map(w=>w==='zeroos'?'ZeroOS':w[0].toUpperCase()+w.slice(1)).join('-');
 assert.equal(wire.toLowerCase(),CLIENT_ADDR_HEADER);
 const legacy={address:'127.0.0.1',socket:'/private/tmp/c12/control/api.sock',caDirectory:'/private/tmp/c12/tls'};
 const profile={...legacy,address:'100.64.12.3',authority:{mode:'stored-profile' as const,origin:'https://beta.example.test',rpId:'beta.example.test',host:'beta.example.test',port:443},certificate:{certificate:'/srv/c/leaf.pem',privateKey:'/srv/c/key.pem'}};
 for(const c of [privateCaddyfile(legacy),privateCaddyfile(profile)]){
  const lines=c.split('\n').filter(l=>new RegExp(CLIENT_ADDR_HEADER,'i').test(l));
  assert.deepEqual(lines,['  header_up '+wire+' {remote_host}'],'exactly one set (not +append, not -delete) of the trusted header, from the TCP peer');
 }
});
