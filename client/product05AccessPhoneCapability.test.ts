/** PRODUCT-05D: capability presentation for the phone layout (personal/ui/capabilityView.ts). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { decideAction, deriveCapabilities, guardAction, parseContext, powerAvailableOf, renderCapabilities, PHONE_DEFAULT_FEATURES, PHONE_FEATURE_KEYS, type DirectAction, type VerifiedContext, type ViewDocument, type ViewElement } from '../personal/ui/capabilityView.ts';
import { DEFAULT_FEATURES, FEATURE_KEYS } from '../src/lib/zeroos/usersAccessClient.ts';

class El implements ViewElement {
 textContent: string | null = ''; hidden = false; className = ''; attrs = new Map<string, string>(); children: El[] = []; listeners = 0;
 constructor(readonly tagName: string) {}
 setAttribute(n: string, v: string) { this.attrs.set(n, v); }
 append(...n: El[]) { this.children.push(...n); }
 replaceChildren(...n: El[]) { this.children = n; }
 addEventListener() { this.listeners++; }
 all(): El[] { return [this, ...this.children.flatMap(c => c.all())]; }
}
const doc: ViewDocument = { createElement: (t: string) => new El(t) };
const OWNER: VerifiedContext = { principal: 'person_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', label: 'Personal', sessionId: 's_abcdefghijkl', repliesAvailable: true };
/** The banned product word, assembled so this file itself stays free of it. */
const BANNED_WORD = new RegExp(['st', 'udio'].join(''), 'i');
const OTHER = { ...OWNER, principal: 'personal-member' } as unknown as VerifiedContext;

test('no verified context: nothing is listed and every action is refused without a request', async () => {
 assert.deepEqual(deriveCapabilities(null), []);
 let ran = 0;
 const r = await guardAction('chat.send', deriveCapabilities(null), async () => { ran++; });
 assert.equal(ran, 0); assert.deepEqual(r, { ran: false, decision: { allowed: false, status: 'signed-out', message: 'Sign in to continue.' } });
});

test('RB3 M3 (retargeted from 05D Video): Video is never listed or allowed on the phone, for any principal', () => {
 for (const ctx of [OWNER, OTHER]) {
  assert.equal(deriveCapabilities(ctx).some(c => (c.id as string) === 'video'), false);
  assert.deepEqual(decideAction('video.generate' as DirectAction, deriveCapabilities(ctx)), { allowed: false, status: 'not-offered', message: 'This action is not offered here.' });
  const root = new El('div'); renderCapabilities(doc, root, deriveCapabilities(ctx));
  assert.ok(!root.all().some(n => /video/i.test(n.textContent ?? '') || n.attrs.get('data-capability') === 'video'));
 }
});

test('a role field or a capabilities array in /context is ignored and grants nothing; 0007/0008 fields are parsed, absent = defaults/false', () => {
 const parsed = parseContext({ ...OWNER, role: 'super', capabilities: ['video', 'power'] });
 assert.ok(parsed.ok);
 // RB3 delta4 (1): `capabilities` is now a known field (read only for capabilities.super); an array grants nothing.
 assert.deepEqual(parsed.ignoredFields, ['role']);
 assert.deepEqual(Object.keys(parsed.context).sort(), ['canPower', 'features', 'label', 'powerAvailable', 'principal', 'repliesAvailable', 'sessionId']);
 assert.deepEqual(parsed.context.features, { chat: true, projects: true, library: false, memory: false, imagine: false, biovault:false }, 'absent features = server defaults');
 assert.equal(parsed.context.canPower, false); assert.equal(parsed.context.powerAvailable, false);
 assert.deepEqual(parseContext({ ...OWNER, principal: 'super' }), { ok: false, reason: 'unknown-principal' });
});

test('RB3 M3: features parse per key (only real booleans count); powerAvailable needs the flag AND canPower; a saved BioVault switch alone grants no screen', () => {
 const p = parseContext({ ...OWNER, features: { chat: false, projects: 'yes', library: 1, memory: true, imagine: 'false', biovault: true, extra: true }, canPower: 'true', powerAvailable: true });
 assert.ok(p.ok);
 assert.deepEqual(p.context.features, { chat: false, projects: true, library: false, memory: true, imagine: false, biovault: true });
 assert.equal(deriveCapabilities(p.context).some(c=>c.id==='biovault'),false);
 assert.equal(p.context.canPower, false, 'only exactly true'); assert.equal(p.context.powerAvailable, false, 'flag without canPower is false');
 for (const bad of [null, [], 'chat', 3]) { const q = parseContext({ ...OWNER, features: bad }); assert.ok(q.ok); assert.deepEqual(q.context.features, { chat: true, projects: true, library: false, memory: false, imagine: false, biovault:false }); }
 const both = parseContext({ ...OWNER, canPower: true, powerAvailable: true }); assert.ok(both.ok); assert.equal(both.context.powerAvailable, true);
 const flagOff = parseContext({ ...OWNER, canPower: true, powerAvailable: false }); assert.ok(flagOff.ok); assert.equal(flagOff.context.powerAvailable, false);
 const noFlag = parseContext({ ...OWNER, canPower: true }); assert.ok(noFlag.ok); assert.equal(noFlag.context.powerAvailable, false, 'absent powerAvailable = false');
 assert.equal(powerAvailableOf({ ...OWNER, powerAvailable: true } as VerifiedContext), false, 'a hand-built context without canPower is still false');
 assert.deepEqual([...PHONE_FEATURE_KEYS], FEATURE_KEYS, 'same feature keys as the host board');
 // 69169 C2: the host board's invite default is the server baseline; the phone's no-context fallback stays narrower and never shows more.
 for (const k of PHONE_FEATURE_KEYS) assert.ok(!PHONE_DEFAULT_FEATURES[k] || DEFAULT_FEATURES[k], k);
});

test('RB3 M3: the list shows only switched-on features with a phone screen; management and power only when the server says so', async () => {
 const ids = (ctx: VerifiedContext) => deriveCapabilities(ctx).map(c => c.id);
 assert.deepEqual(ids(OWNER), ['chat-replies', 'saved-conversations', 'projects']);
 const p = (extra: Record<string, unknown>) => { const r = parseContext({ ...OWNER, ...extra }); assert.ok(r.ok); return r.context; };
 assert.deepEqual(ids(p({ features: { chat: false, projects: true, library: true, memory: true, imagine: true } })), ['projects'], 'Library/Memory/Imagine have no phone screen');
 assert.deepEqual(ids(p({ features: { chat: true, projects: false } })), ['chat-replies', 'saved-conversations']);
 // RB3 delta3 (d): management alone (even on the owner's phone) is not Super; Users & Access needs the server's Super flag too.
 assert.deepEqual(ids(p({ management: { version: 1, grantRevision: 1, actions: ['users.list'] } })), ['chat-replies', 'saved-conversations', 'projects']);
 const flagged = parseContext({ ...OWNER, management: { version: 1, grantRevision: 1, actions: ['users.list'] }, superFlagForTest: true }, 'superFlagForTest'); assert.ok(flagged.ok);
 assert.deepEqual(ids(flagged.context), ['chat-replies', 'saved-conversations', 'projects', 'management']);
 assert.deepEqual(ids(p({ canPower: true, powerAvailable: true })), ['chat-replies', 'saved-conversations', 'projects', 'power']);
 assert.equal(deriveCapabilities(OWNER).find(c => c.id === 'management'), undefined);
 const caps = deriveCapabilities(OWNER);
 const blocked: DirectAction[] = ['video.generate' as DirectAction, 'management.people', 'management.requests', 'management.grant-super', 'power.restart', 'power.shutdown', 'dictation.start', 'voice.start', 'library.upload', 'memory.read', 'vision.attach', 'image.generate', 'health.upload'];
 let ran = 0;
 for (const action of blocked) { const r = await guardAction(action, caps, async () => { ran++; }); assert.equal(r.ran, false, action); }
 assert.equal(ran, 0, 'no request is made for a blocked action');
 assert.equal((await guardAction('chat.send', caps, async () => 'sent')).ran, true, 'Chat with replies available still works');
 assert.equal((await guardAction('chat.send', deriveCapabilities({ ...OWNER, repliesAvailable: false }), async () => 'sent')).ran, false);
 assert.equal((await guardAction('chat.send', deriveCapabilities(p({ features: { chat: false } })), async () => 'sent')).ran, false, 'chat switched off');
 assert.equal(decideAction('management.grant-super', deriveCapabilities(p({ management: { version: 1, grantRevision: 1, actions: ['users.list'] }, canPower: true, powerAvailable: true }))).allowed, false, 'never a phone action');
});

test('render: no controls, no listeners, no button elements; only "On for you" and "This Mac" groups; no planned or later copy', () => {
 const root = new El('div'); renderCapabilities(doc, root, deriveCapabilities({ ...OWNER, super: true, management: { version: 1, grantRevision: 1, actions: ['users.list'] } } as VerifiedContext));
 const all = root.all();
 assert.equal(all.filter(n => n.tagName === 'button').length, 0, 'main.ts controls() would re-enable buttons');
 assert.equal(all.reduce((s, n) => s + n.listeners, 0), 0);
 assert.equal(all.filter(n => n.className === 'capability-control').length, 0);
 assert.deepEqual(root.children.map(s => s.attrs.get('data-group')), ['features', 'admin']);
 assert.deepEqual(root.children.map(s => s.children[0].textContent), ['On for you', 'This Mac']);
 assert.ok(!all.some(n => /planned|later|not available|preview/i.test(n.textContent ?? '')));
 assert.ok(!all.some(n => BANNED_WORD.test(n.textContent ?? '')));
});

test('render with no capabilities hides the panel', () => {
 const root = new El('div'); renderCapabilities(doc, root, []);
 assert.equal(root.hidden, true); assert.equal(root.children.length, 0); assert.equal(root.attrs.get('data-capabilities'), 'none');
});

test('registered Personal context retains its validated principal and never gains Video or management authority',async()=>{
 const principal='person_'+'a'.repeat(32),parsed=parseContext({...OWNER,principal,role:'super'});assert.ok(parsed.ok);assert.equal(parsed.context.principal,principal);const capabilities=deriveCapabilities(parsed.context);
 assert.equal(capabilities.some(c=>(c.id as string)==='video'),false);let calls=0;assert.equal((await guardAction('management.people',capabilities,async()=>{calls++;})).ran,false);assert.equal(calls,0);
 for(const principal of ['person_../owner-personal','person_'+'A'.repeat(32),'studio','person_short'])assert.equal(parseContext({...OWNER,principal}).ok,false);
});
test('verified protected management projection offers only narrow people actions and never Super delegation',()=>{
 const parsed=parseContext({principal:'person_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',label:'Personal',sessionId:'s_123456789abc',repliesAvailable:true,management:{version:1,grantRevision:2,actions:['users.list','users.invite']},superFlagForTest:true},'superFlagForTest');/* RB3 delta3 (d): a Super by the server flag */assert.equal(parsed.ok,true);if(!parsed.ok)return;const caps=deriveCapabilities(parsed.context);assert.equal(decideAction('management.people',caps).allowed,true);assert.equal(decideAction('management.grant-super',caps).allowed,false);
 const ordinary=parseContext({...parsed.context,principal:'person_'+'a'.repeat(32)});assert.equal(ordinary.ok,true);if(ordinary.ok)assert.equal(ordinary.context.management,undefined);
 const invalid=parseContext({...parsed.context,management:{version:1,grantRevision:2,actions:['users.list','grant-super']}});assert.equal(invalid.ok,true);if(invalid.ok)assert.equal(invalid.context.management,undefined);
});

test('own displayName is optional bounded text, never a capability',()=>{
 for(const displayName of ['Alice <b>literal</b>','Bob']){const p=parseContext({...OWNER,displayName});assert.ok(p.ok);if(p.ok){assert.equal(p.context.displayName,displayName);assert.equal(p.context.super,undefined);}}
 for(const displayName of ['',42,[],{},'x'.repeat(201)]){const p=parseContext({...OWNER,displayName});assert.ok(p.ok);if(p.ok)assert.equal(p.context.displayName,undefined);}
 const legacy=parseContext(OWNER);assert.ok(legacy.ok);if(legacy.ok)assert.equal(legacy.context.label,'Personal');
});
