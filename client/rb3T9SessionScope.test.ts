// RB3 T9 (Auditor check 16 B5): the Security "Session scope" row shows role-correct copy (roles: User, Super, Mac admin).
// The server's /session/status "scope" is a wire value (server/routes/session.ts, owned by Server Engineer); the client
// maps it to display text and never shows the wire string.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getSessionStatus, sessionScopeLabel } from '../src/lib/zeroos/sessionStatusApi';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const WIRE='local owner session';
test('Session scope: the old wire value from the server shows as "Mac admin session"',async()=>{
 const real=globalThis.fetch;
 globalThis.fetch=(async()=>new Response(JSON.stringify({ok:true,data:{authenticated:true,transport:'HttpOnly session cookie',scope:WIRE}}),{status:200})) as typeof fetch;
 try{const s=await getSessionStatus();assert.equal(sessionScopeLabel(s),'Mac admin session');}finally{globalThis.fetch=real;}
 assert.equal(sessionScopeLabel({authenticated:true,transport:'HttpOnly session cookie',scope:'local Mac admin session'}),'Mac admin session');
 assert.equal(sessionScopeLabel(null),'—');
 assert.equal(sessionScopeLabel({authenticated:false,transport:'HttpOnly session cookie',scope:''}),'Not signed in','not signed in: honest at the source (r4 N4)');
 assert.equal(sessionScopeLabel({authenticated:false,transport:'HttpOnly session cookie',scope:WIRE}),'Not signed in');
});
test('Session scope: the fallback when the server sends no data has no owner text',async()=>{
 const real=globalThis.fetch;
 globalThis.fetch=(async()=>new Response(JSON.stringify({ok:true}),{status:200})) as typeof fetch;
 try{const s=await getSessionStatus();assert.doesNotMatch(JSON.stringify(s),/owner/i);assert.doesNotMatch(sessionScopeLabel(s),/owner/i);}finally{globalThis.fetch=real;}
});
test('Security renders the Session scope row through the label, never the wire value',()=>{
 const s=fs.readFileSync(path.join(ROOT,'src/components/zeroos/system/Security.tsx'),'utf8');
 assert.match(s,/<Row label="Session scope" value=\{sessionScopeLabel\(session\)\} \/>/);
 assert.doesNotMatch(s,/session\?\.scope/);
 const api=fs.readFileSync(path.join(ROOT,'src/lib/zeroos/sessionStatusApi.ts'),'utf8');
 assert.doesNotMatch(api,/owner/i);
 for(const f of ['src/components/zeroos/system/Security.tsx','src/components/zeroos/system/Permissions.tsx','src/components/zeroos/users.tsx'])
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT,f),'utf8'),/status\??\.principal|permission\??\.principal/,`${f}: no raw principal (r4 C1)`);
});
