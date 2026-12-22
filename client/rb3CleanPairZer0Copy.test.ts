// RB3 delta-clean (Helper2 sweep): the Mac app has no "Pair ZER0" button any more (Ruling 14; pairing is automatic while the
// Mac admin session is unlocked, Owner t519u), so no client copy tells anyone to click it.
import assert from 'node:assert/strict';
import {readdirSync,readFileSync,statSync} from 'node:fs';
import test from 'node:test';
const root=new URL('../',import.meta.url);
function walk(dir:string,out:string[]=[]){for(const n of readdirSync(new URL(dir,root))){const p=dir+'/'+n;if(n==='node_modules')continue;if(statSync(new URL(p,root)).isDirectory())walk(p,out);else if(/\.(ts|tsx|html|mjs)$/.test(n)&&!/\.test\./.test(n))out.push(p);}return out;}
test('RB3 clean: no client source says Click Pair ZER0',()=>{
 const files=[...walk('src'),...walk('personal'),...walk('scripts'),...readdirSync(new URL('client',root)).filter(n=>/\.(ts|tsx)$/.test(n)&&!/\.test\./.test(n)).map(n=>'client/'+n)];
 assert.ok(files.length>50);
 const hits=files.filter(f=>/Click Pair ZER0/i.test(readFileSync(new URL(f,root),'utf8')));
 assert.deepEqual(hits,[]);
});
test('RB3 clean: the missed pairing window points at the unlocked Mac admin session',()=>{
 const s=readFileSync(new URL('src/lib/zeroos/browserProof.ts',root),'utf8');
 assert.match(s,/'Pairing is open only while the Admin session is unlocked in zeroOS\. Unlock it in zeroOS, then Reconnect right away\. At least 20 seconds must remain\. No new key was prepared\.'/);
});
