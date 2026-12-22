// se/217-copy-identity: user-visible Mac/device copy in the server identity and pairing slice.
import ts from 'typescript';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import type { IdentityRuntime, IdentityStore, IdentityTicket } from './identity.js';
import type { RequiredRootBinding } from './identitySelection.js';
import { DeviceRegistry } from './deviceDetails.js';
import { devicesView, superDevicesView, ownDevicesView } from './deviceDetails.js';
import { createDeviceHandles } from './deviceHandle.js';
import * as permissions from './permissions.js';
import { macRb3, type Rb3Deps } from './routes/helper2Rb3.js';
import { MAC_ADMIN_ROUTE_REFUSAL } from './routes/identity.js';
import { describeUserAgent, clientDeviceLabel } from '../shared/contracts/clientDevice.js';
import { IDENTITY_UNAVAILABLE } from '../shared/contracts/identity.js';
import { P3_CONNECT_COPY } from '../shared/contracts/p3Setup.js';
import { MOBILE_ERRORS } from './identityMobileApprovals.js';
import { createHostUsersAccessApi } from '../src/lib/zeroos/hostUsersAccessApi.js';
import * as hostUsersAccessApiModule from '../src/lib/zeroos/hostUsersAccessApi.js';
const HOST_NOT_DONE = (hostUsersAccessApiModule as unknown as Record<string, string>).HOST_NOT_DONE;
const hostDisplayMessage = (hostUsersAccessApiModule as unknown as { hostDisplayMessage: (raw: string) => string }).hostDisplayMessage;
import { notDone } from '../src/lib/zeroos/usersAccessBoard.js';

const BAD = /\bMac\b|\bmacOS\b|\bdevices?\b/i;
const src = (p: string) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const clean = (text: string, label: string) => assert.doesNotMatch(text, BAD, label + ': ' + text);
const BT = String.fromCharCode(96);

const STORE = { schemaVersion: 5, kind: 'zeroos-identity', storeId: 's', epoch: 1, revision: 1, accounts: [] } as unknown as IdentityStore;
const runtime = { snapshot: () => structuredClone(STORE), hostUsersView: () => ({}) } as unknown as IdentityRuntime;
const personal = { id: 1, session: { id: 'sess-a', account: 'user-a', context: 'personal', audience: 'private-personal' }, valid: () => true, release() {} } as unknown as IdentityTicket;
const deps = (): Rb3Deps => ({ now: () => 1, registry: new DeviceRegistry(), isSuper: () => false, settings: { read: async () => ({}), update: async () => ({}) }, telemetry: async () => ({}) } as unknown as Rb3Deps);

test('copy: RB3 Local Admin refusal on this computer, code unchanged', async () => {
  const r = await macRb3(runtime, personal, {} as RequiredRootBinding, { method: 'GET', pathname: '/identity/users-access/devices', search: '', origin: undefined, contentOrigin: 'http://content.invalid', readBody: async () => undefined }, deps());
  assert.equal(r.status, 403);
  assert.equal((r.body as { code: string }).code, 'ZEROOS-IDENTITY-003');
  const message = (r.body as { error: { message: string } }).error.message;
  assert.equal(message, 'Admin access on this computer is required. Open zeroOS on this computer.');
  clean(message, 'rb3');
});
test('copy: Mac admin route refusal', () => {
  assert.equal(MAC_ADMIN_ROUTE_REFUSAL, 'This needs the Admin sign-in on this computer. You are signed in with a personal session, which cannot open it. Open zeroOS from its controller on this computer. Nothing changed.');
});
test('copy: identity route refusals and session scope (source)', () => {
  const route = src('server/routes/identity.ts');
  assert.ok(route.includes("'Admin access on this computer is required. Open zeroOS on this computer.'"));
  assert.ok(route.includes("'Not done. Nothing changed. Refresh and try again; zeroOS on this computer may ask you to unlock once.'"));
  assert.ok(route.includes("'ZEROOS-IDENTITY-003'"));
  for (const line of route.split('\n').filter(l => /deliver\(|message:/.test(l) && !/^\s*(\/\/|\*)/.test(l))) clean(line, 'routes/identity');
  assert.ok(src('server/routes/session.ts').includes('scope: "local Mac admin session"'));
});
test('copy: identity core, admission, mobile, remote, entry, index, private route strings', () => {
  const want: Array<[string, string]> = [
    ['server/identity.ts', 'Not available in this build: Admin-only identity core. Nothing was sent and nothing changed.'],
    ['server/identity.ts', 'There is no such account: only the Admin and registered people exist.'],
    ['server/identity.ts', 'Offline restore promotion requires review on this computer.'],
    ['server/identity.ts', 'zeroOS stopped without closing sign-in safely. Affected accounts unknown; review required on this computer.'],
    ['server/identity.ts', "'This computer’s private route changed.'"],
    ['server/identity.ts', 'Use this computer’s Tailscale connection for private access after restart.'],
    ['server/identity.ts', 'zeroOS moves the unfinished setup files aside on this computer.'],
    ['server/identity.ts', 'connect this computer to it, create a key for inviting iPhones'],
    ['server/identity.ts', 'This existing grant needs Admin review on this computer.'],
    ['server/identity.ts', 'Users & Access on this computer: '],
    ['server/identity.ts', '· this computer' + BT],
    ['server/identity.ts', 'Only the Local Admin on this computer can review a hold.'],
    ['server/identity.ts', 'in Users & Access on this computer.'],
    ['server/identityAdmission.ts', 'Content is unavailable or held. Review the hold on this computer.'],
    ['server/identityMobileApprovals.ts', 'Phone invitations are not configured on this computer.'],
    ['server/identityMobileApprovals.ts', '"This sign-in can\'t approve requests. Contact your Admin."'],
    ['server/identityRemoteSection.ts', 'The Admin account is not active.'],
    ['server/index.ts', 'Trusted browser proof is absent or ended. Use Open zeroOS on this computer.'],
    ['server/privateRouteSelection.ts', "'This computer’s private route is unavailable.'"],
    ['server/privateRouteSelection.ts', "'This computer’s private route is ambiguous.'"],
    ['server/routes/identityEntry.ts', "'Browser on this computer'"],
    ['server/routes/helper2Rb3.ts', "'Admin access on this computer is required. Open zeroOS on this computer.'"],
    ['server/ordinarySettings.ts', "'Settings could not be read on this computer.'"],
    ['server/ordinarySettings.ts', 'Only the Admin can change '],
  ];
  for (const [file, text] of want) assert.ok(src(file).includes(text), file + ' missing: ' + text);
  assert.equal(src('server/routes/helper2Rb3.ts').split('Admin access on this computer is required.').length - 1, 2);
  assert.equal(src('server/privateRouteSelection.ts').split('This computer’s private route is unavailable.').length - 1, 2);
  for (const file of ['server/identity.ts', 'server/identityAdmission.ts', 'server/identityMobileApprovals.ts', 'server/identityRemoteSection.ts', 'server/privateRouteSelection.ts', 'server/routes/helper2Rb3.ts', 'server/ordinarySettings.ts']) {
    for (const line of src(file).split('\n')) {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
      const lits = line.match(/(['"])(?:\\.|(?!\1).)*\1/g) ?? [];
      const tpl = line.match(new RegExp(BT + '[^' + BT + ']*' + BT, 'g')) ?? [];
      for (const lit of [...lits, ...tpl]) if (/\s/.test(lit) && lit !== "'Mac admin'") assert.doesNotMatch(lit, /\bMac\b|this device/i, file + ': ' + lit);
    }
  }
});
test('copy: stored role template and device kind stay unchanged', () => {
  assert.ok(src('server/identity.ts').includes("template: 'Mac admin'"));
  assert.ok(src('server/deviceDetails.ts').includes("'Mac', 'Windows PC'"));
  assert.ok(src('server/accountDeletion.ts').includes("'Mac','Windows PC'"));
});
test('copy: shared contracts', () => {
  assert.equal(IDENTITY_UNAVAILABLE.disabled, 'Accounts are not enabled in this build. The Supervisor serves one local Admin session; it is not an account.');
  assert.equal(IDENTITY_UNAVAILABLE.uninitialized, 'No identity store exists on this computer. Nothing was created.');
  const p3 = P3_CONNECT_COPY as unknown as Record<string, string>;
  assert.equal(p3.E7, "zeroOS couldn't reach Tailscale. Check this computer's internet connection, then press Connect again. Nothing was changed.");
  assert.match(p3.E8, /^This computer could not join the network\./);
  assert.equal(p3.E11, 'This computer did not confirm this change. Confirm it in zeroOS on this computer and try again.');
  for (const v of [IDENTITY_UNAVAILABLE.disabled, IDENTITY_UNAVAILABLE.uninitialized, p3.E7, p3.E8, p3.E11]) clean(v, 'shared');
  assert.equal(MOBILE_ERRORS.MOBILE_PROVIDER_UNAVAILABLE[1], 'Phone invitations are not configured on this computer.');
});
test('copy: Mac browser sign-in shows as a computer, stored name unchanged', () => {
  const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
  assert.equal(describeUserAgent(ua).name, 'Mac', 'stored/wire name stays Mac');
  assert.equal(clientDeviceLabel(ua), 'Computer · Safari');
});
test('copy: raw host error text is mapped to approved copy', async () => {
  const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
  const api = createHostUsersAccessApi('http://127.0.0.1:1', reply(500, { ok: false, code: 'X', error: { message: 'ENOENT /Users/example/Library/secret exploded on this Mac device' } }));
  const err = await api.view().then(() => null, (e: Error) => e);
  assert.ok(err);
  assert.equal(notDone(err), 'Users & Access could not be loaded. Refresh and try again.');
  const known = createHostUsersAccessApi('http://127.0.0.1:1', reply(409, { ok: false, error: { message: 'The prompt filter change was not confirmed. Refresh Users & Access.' } }));
  const e2 = await known.view().then(() => null, (e: Error) => e);
  assert.equal(notDone(e2), 'The prompt filter change was not confirmed. Refresh Users & Access.');
  const old = createHostUsersAccessApi('http://127.0.0.1:1', reply(403, { ok: false, code: 'ZEROOS-IDENTITY-003', error: { message: 'The Local Admin context on this Mac is required.' } }));
  const e3 = await old.view().then(() => null, (e: Error) => e);
  clean(notDone(e3), 'old server text');
});

// ---- v2: Design Reviewer rulings ----
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const V2_NOW = 1_800_000_000_000;
function v2Store(): IdentityStore {
  const c = (id: string, state: string) => ({ id, publicKey: 'pk', userHandle: 'uh', counter: 0, transports: [], backedUp: false, deviceType: 'singleDevice', state, revision: 1, browserDigest: 'bd', readBack: 'RB', invitationId: 'i', expiresAt: V2_NOW + 1, epoch: 1, generation: 1 });
  return { accounts: [{ id: 'studio', template: 'Mac admin', displayName: 'Admin' },
    { id: 'user-a', template: 'User', displayName: 'Ann', lifecycle: 'active', hold: null, remote: { credentials: [c('ca1', 'active'), c('ca2', 'active'), c('cap', 'pending')], invitations: [] } },
    { id: 'user-b', template: 'User', displayName: 'Bo', lifecycle: 'active', hold: null, remote: { credentials: [c('cb1', 'active')], invitations: [] } }],
    remote: { credentials: [c('co1', 'active')], invitations: [] } } as unknown as IdentityStore;
}

test('v2 copy: ruled strings (mobile approval, claimant label, Admin access refusals, E11)', () => {
  assert.equal(MOBILE_ERRORS.MOBILE_APPROVAL_KEY_UNAVAILABLE[1], 'This sign-in can\'t approve requests. Contact your Admin.');
  assert.ok(src('server/routes/identityEntry.ts').includes("'Browser on this computer'"));
  assert.ok(!src('server/routes/identityEntry.ts').includes("'This computer browser'"));
  const want = "'Admin access on this computer is required. Open zeroOS on this computer.'";
  assert.equal(src('server/routes/helper2Rb3.ts').split(want).length - 1, 2);
  assert.equal(src('server/routes/identity.ts').split(want).length - 1, 1);
  for (const f of ['server/routes/helper2Rb3.ts', 'server/routes/identity.ts'])
    assert.ok(!src(f).includes('The Local Admin context on this computer is required'), f);
  const p3 = P3_CONNECT_COPY as unknown as Record<string, string>;
  assert.equal(p3.E11, 'This computer did not confirm this change. Confirm it in zeroOS on this computer and try again.');
  // E11 is answered only on the host Admin P3 setup route (admin session, host-local, trusted UI origin).
  const route = src('server/routes/identity.ts');
  assert.match(route, /if\(url\.pathname===P3_SETUP_ENDPOINT\)\{\n\s*if\(!binding\|\|req\.headers\.origin!==TRUSTED_UI_ORIGIN\|\|ticket\.session\.context!=='admin'\|\|ticket\.session\.audience!=='host-local'\|\|url\.search\)return adminOnly\(\);/);
});

test('v2 copy: device views show Computer / Unknown sign-in; stored names unchanged', () => {
  const r = new DeviceRegistry();
  r.observe({ account: 'user-a', credentialId: 'ca1', userAgent: MAC_UA, at: V2_NOW, signedIn: true });
  r.observe({ account: 'user-a', credentialId: 'ca2', userAgent: 'unrecognized private text', at: V2_NOW, signedIn: true });
  r.observeEnrollment({ account: 'user-a', credentialId: 'cap', userAgent: MAC_UA });
  const H = createDeviceHandles(Buffer.alloc(32, 7)).forSession('sess-test');
  const v = devicesView(v2Store(), r, V2_NOW);
  const ann = v.people.find(p => p.id === 'user-a')!;
  assert.equal(ann.devices.find(d => d.id === 'ca1')!.name, 'Computer');
  assert.equal(ann.devices.find(d => d.id === 'ca2')!.name, 'Unknown sign-in');
  assert.equal(v.pending[0].device.name, 'Computer');
  const sup = superDevicesView(v, H), own = ownDevicesView(v, 'user-a', H);
  for (const d of [...sup.people.flatMap(p => p.devices), ...own.devices]) assert.ok(!['Mac', 'Unknown device'].includes(d.name), d.name);
  assert.ok(own.devices.some(d => d.name === 'Computer') && own.devices.some(d => d.name === 'Unknown sign-in'));
  assert.equal(sup.pending[0].device.name, 'Computer');
  // stored / wire values unchanged
  assert.equal(r.get('user-a', 'ca1')!.name, 'Mac');
  assert.equal(r.get('user-a', 'ca2')!.name, 'Unknown device');
  assert.equal(describeUserAgent(MAC_UA).name, 'Mac');
  assert.equal(describeUserAgent(undefined).name, 'Unknown device');
  // role checks in the views still use the stored template
  assert.ok(v2Store().accounts.some(a => (a as { template: string }).template === 'Mac admin'));
  assert.deepEqual(v.people.map(p => p.id).sort(), ['user-a', 'user-b']);
});

test('v2 copy: session descriptions shown as Personal sign-in / Personal browser; stored description unchanged', () => {
  const t = src('server/identity.ts');
  assert.ok(t.includes("return this.issue('Personal device'"), 'stored session description stays');
  assert.match(t, /description: sessionDisplayDescription\(session\.description\)/);
  assert.match(t, /target: sessionDisplayDescription\(session\.description\)/);
  assert.match(t, /target: sessionDisplayDescription\(target\.description\)/);
});

test('v2 copy: permissions status shows principalLabel Admin; constant and principal id unchanged', async () => {
  const st = await permissions.status() as unknown as { principal: string; principalLabel: string };
  assert.equal(st.principalLabel, 'Admin');
  assert.equal(permissions.PRINCIPAL_LABEL, 'Mac admin');
  assert.equal(st.principal, 'local-owner');
});

test('v2 copy: leftover device strings use sign-in wording', () => {
  const t = src('server/identity.ts');
  assert.ok(t.includes('try Add sign-in again in two minutes. No invite was created.'));
  assert.ok(t.includes('revoke a sign-in you no longer use and select Add sign-in again.'));
  assert.ok(!t.includes('Add device again'));
  assert.equal(clientDeviceLabel(undefined), 'Unknown sign-in');
  assert.equal(clientDeviceLabel(MAC_UA), 'Computer · Safari');
});

// ---- v3: Code Reviewer findings ----
const V3_FALLBACK = 'Users & Access could not be loaded. Refresh and try again.';
const V3_ADMIN = 'Admin access on this computer is required. Open zeroOS on this computer.';
const V3_LEGACY = 'The Local Admin context on this Mac is required.';
test('v3 probe: raw /private/tmp path is not shown', () => {
  assert.equal(hostDisplayMessage('EACCES: permission denied, open /private/tmp/zeroos/store.json'), V3_FALLBACK);
});
test('v3 probe: ~/ path is not shown', () => {
  assert.equal(hostDisplayMessage('Could not read ~/Library/zeroOS/config.json'), V3_FALLBACK);
});
test('v3 probe: lowercase errno is not shown', () => {
  assert.equal(hostDisplayMessage('enoent: no such file or directory'), V3_FALLBACK);
});
test('v3 probe: bare carriage return is not shown', () => {
  assert.equal(hostDisplayMessage('Refresh.\rSomething else happened'), V3_FALLBACK);
});
test('v3 probe: JSON body is not shown', () => {
  assert.equal(hostDisplayMessage('{"ok":false,"error":{"message":"boom"}}'), V3_FALLBACK);
});
test('v3 probe: HTML body is not shown', () => {
  assert.equal(hostDisplayMessage('<html><body>502 Bad Gateway</body></html>'), V3_FALLBACK);
});
test('v3 probe: 1440-character text is not shown', () => {
  assert.equal(hostDisplayMessage('The change was not confirmed. '.repeat(48)), V3_FALLBACK);
});
test('v3 probe: U+2028 line separator is not shown', () => {
  assert.equal(hostDisplayMessage('Refresh.\u2028Something else happened'), V3_FALLBACK);
});
test('v3 probe: lowercase "mac" and uppercase "MAC" are not shown', () => {
  assert.equal(hostDisplayMessage('could not reach the mac service'), V3_FALLBACK);
  assert.equal(hostDisplayMessage('COULD NOT REACH THE MAC SERVICE'), V3_FALLBACK);
  assert.equal(hostDisplayMessage('macos refused the request'), V3_FALLBACK);
});
test('v3 probe 10: prefixed or suffixed legacy message shows only the approved copy', () => {
  assert.equal(hostDisplayMessage('Error: ' + V3_LEGACY), V3_ADMIN);
  assert.equal(hostDisplayMessage('ZEROOS-IDENTITY-003: ' + V3_LEGACY), V3_ADMIN);
  assert.equal(hostDisplayMessage(V3_LEGACY + ' (403)'), V3_ADMIN);
  assert.equal(hostDisplayMessage('  ' + V3_LEGACY + '  '), V3_ADMIN);
});
test('v3 probe 11: the approval refusal keeps its action for the Admin viewer', () => {
  const want = 'Only the Admin can approve this. Sign in as the Admin on this computer.';
  assert.equal(hostDisplayMessage('Only the Mac admin can approve this.'), want);
  assert.equal(hostDisplayMessage('Only the Mac admin can approve this request. Nothing changed.'), want);
});
test('v3: unknown server text is never passed through', () => {
  for (const m of ['Some new server sentence.', 'Not done. Unexpected answer.', 'Refresh and try again.']) assert.equal(hostDisplayMessage(m), V3_FALLBACK, m);
  assert.equal(HOST_NOT_DONE, V3_FALLBACK);
});
test('v3: known reviewed messages map to approved copy', () => {
  assert.equal(hostDisplayMessage('Not confirmed on this Mac. Nothing changed.'), 'Not confirmed on this computer. Nothing changed.');
  assert.equal(hostDisplayMessage('Confirmation declined on this Mac.'), 'Confirmation declined on this computer.');
  assert.equal(hostDisplayMessage('The prompt filter change was not confirmed. Refresh Users & Access.'), 'The prompt filter change was not confirmed. Refresh Users & Access.');
  assert.equal(hostDisplayMessage(''), V3_FALLBACK);
});
test('v3: session scope wire value stays "local Mac admin session"', () => {
  assert.ok(src('server/routes/session.ts').includes('scope: "local Mac admin session"'));
});
test('v3: DR follow-ups E3 "other computers" and fallback sign-in name', () => {
  const p3 = P3_CONNECT_COPY as unknown as Record<string, string>;
  assert.match(p3.E3, /other things \(other computers, people or rules\)/);
  assert.ok(!p3.E3.includes('other devices'));
  const r = new DeviceRegistry();
  const v = devicesView(v2Store(), r, V2_NOW);
  const bo = v.people.find(p => p.id === 'user-b')!;
  assert.equal(bo.devices[0].name, 'Sign-in');
});

test('v3 merge 1: approval refusal "this request." maps to refusal copy that keeps the action', () => {
  const want = 'Only the Admin can approve this. Sign in as the Admin on this computer.';
  assert.equal(hostDisplayMessage('Only the Mac admin can approve this request.'), want);
  assert.notEqual(hostDisplayMessage('Only the Mac admin can approve this request.'), V3_FALLBACK);
});
test('v3 merge 1: all-caps approval refusal (MAC) maps to the same refusal copy', () => {
  const want = 'Only the Admin can approve this. Sign in as the Admin on this computer.';
  assert.equal(hostDisplayMessage('ONLY THE MAC ADMIN CAN APPROVE THIS REQUEST.'), want);
  assert.equal(hostDisplayMessage('only the mac admin can approve this.'), want);
});
test('v3 merge 2: extra text around a legacy message is never passed through', () => {
  for (const m of ['Error: ' + V3_LEGACY, V3_LEGACY + ' Call support at 555.', 'Note: Not confirmed on this Mac. Nothing changed. Thanks', 'See /private/tmp/x: ' + V3_LEGACY]) {
    const out = hostDisplayMessage(m);
    for (const extra of ['Error:', 'Call support', '555', 'Note:', 'Thanks', '/private/tmp']) assert.ok(!out.includes(extra), m + ' -> ' + out);
    assert.ok([V3_ADMIN, 'Not confirmed on this computer. Nothing changed.', V3_FALLBACK].includes(out), out);
    assert.doesNotMatch(out, /\bmac\b/i);
  }
});
test('v3 merge 4: hostDisplayMessage is a stable named export, also reachable via a namespace import', () => {
  assert.equal(typeof hostDisplayMessage, 'function');
  assert.equal(typeof (hostUsersAccessApiModule as Record<string, unknown>).hostDisplayMessage, 'function');
  assert.equal((hostUsersAccessApiModule as Record<string, unknown>).hostDisplayMessage, hostDisplayMessage);
  assert.match(src('src/lib/zeroos/hostUsersAccessApi.ts'), /export function hostDisplayMessage\(/);
});

test('v3 board: 403 ZEROOS-IDENTITY-003 explains how to get Admin access', () => {
  assert.equal(hostDisplayMessage('Not allowed here.'), "This action isn't allowed here. Open zeroOS as Admin on this computer.");
});
test('v3 board: deletion-pending wording keeps "deletion is pending" and never claims nothing changed', () => {
  for (const m of ['Access ended. Data deletion is pending.', 'Account access has ended. Permanent data deletion is pending. Restart zeroOS to retry cleanup; do not restore an older build.']) {
    const out = hostDisplayMessage(m);
    assert.match(out, /deletion is pending/, m);
    assert.doesNotMatch(out, /Nothing changed|were deleted/, m);
  }
});

// ---- v4 ----
const V4_REFUSAL = 'Only the Admin can approve this. Sign in as the Admin on this computer.';
const V4_REMOVE = 'Not done. Removing one sign-in is not switched on on this computer yet, so nothing changed. To sign it out now, block them or use Sign out everywhere.';
const V4_VERIFY = 'Could not verify removal. Refresh the sign-in list and check it before trying again.';
const V4_REMOVE_OLD = 'Not done. Removing one device is not switched on on this Mac yet, so nothing changed. To sign it out now, block them or use Sign out everywhere.';
const V4_VERIFY_OLD = 'Could not verify removal. Refresh the device list and check it before trying again.';
function v4ApprovedOutputs(): string[] {
  const text = src('src/lib/zeroos/hostUsersAccessApi.ts');
  const file = ts.createSourceFile('copy.ts', text, ts.ScriptTarget.Latest, true);
  const constants = new Map<string, string>();
  const outs = new Set<string>();
  // Read literals and named entries without evaluating source. Fail on unfamiliar output forms.
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const decl of statement.declarationList.declarations) {
      const name = decl.name.getText(file), value = decl.initializer;
      if (!value) continue;
      if (ts.isStringLiteral(value)) constants.set(name, value.text);
      if (name !== 'HOST_DR_ACTION_COPY' && name !== 'HOST_APPROVED_COPY') continue;
      assert.ok(ts.isCallExpression(value) && value.expression.getText(file) === 'Object.freeze');
      const arg = value.arguments[0];
      const data = ts.isAsExpression(arg) ? arg.expression : arg;
      if (name === 'HOST_DR_ACTION_COPY') {
        assert.ok(ts.isObjectLiteralExpression(data));
        for (const item of data.properties) {
          assert.ok(ts.isPropertyAssignment(item) && ts.isStringLiteral(item.initializer));
          constants.set(name + '.' + item.name.getText(file), item.initializer.text);
        }
      } else {
        assert.ok(ts.isArrayLiteralExpression(data));
        for (const row of data.elements) {
          assert.ok(ts.isArrayLiteralExpression(row) && row.elements.length === 2);
          const item = row.elements[1];
          const output = ts.isStringLiteral(item) ? item.text : constants.get(item.getText(file));
          assert.ok(output, 'unresolved output ' + item.getText(file));
          outs.add(output);
        }
      }
    }
  }
  outs.add(V4_REFUSAL); outs.add(V3_FALLBACK);
  return [...outs];
}
test('v4 M1: every approved output maps to itself (idempotent second pass)', () => {
  const outs = v4ApprovedOutputs();
  assert.ok(outs.length >= 30, 'approved outputs found: ' + outs.length);
  for (const x of [V4_REFUSAL, V4_REMOVE, V4_VERIFY]) assert.ok(outs.includes(x), 'missing approved output: ' + x);
  for (const x of outs) assert.equal(hostDisplayMessage(x), x, 'approved output changed on second pass: ' + x);
});
test('v4 M1: mapping twice equals mapping once for every probe', () => {
  const probes = [
    'EACCES: permission denied, open /private/tmp/zeroos/store.json', 'Could not read ~/Library/zeroOS/config.json', 'enoent: no such file or directory',
    'Refresh.\rSomething else happened', '{"ok":false,"error":{"message":"boom"}}', '<html><body>502 Bad Gateway</body></html>',
    'The change was not confirmed. '.repeat(48), 'Refresh.\u2028Something else happened', 'could not reach the mac service', 'COULD NOT REACH THE MAC SERVICE',
    'Error: ' + V3_LEGACY, V3_LEGACY + ' (403)', V3_LEGACY, 'Only the Mac admin can approve this request.', 'ONLY THE MAC ADMIN CAN APPROVE THIS REQUEST.',
    'Confirmation declined on this Mac.', 'Not confirmed on this Mac. Nothing changed.', 'Not allowed here.', 'Access ended. Data deletion is pending.',
    V4_REMOVE_OLD, V4_VERIFY_OLD, V4_REMOVE, V4_VERIFY, V4_REFUSAL, '', 'Some new server sentence.',
  ];
  for (const p of probes) { const once = hostDisplayMessage(p); assert.equal(hostDisplayMessage(once), once, 'second pass changed: ' + JSON.stringify(p.slice(0, 60))); }
});
test('v4 M1 end-to-end: fake fetch 403 -> createHostUsersAccessApi -> board notDone keeps the approved copy', async () => {
  const reply = (message: string) => (async () => new Response(JSON.stringify({ ok: false, code: 'ZEROOS-IDENTITY-003', error: { message } }), { status: 403, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
  const cases: [string, string][] = [
    ['Only the Mac admin can approve this request.', V4_REFUSAL],
    ['ONLY THE MAC ADMIN CAN APPROVE THIS REQUEST.', V4_REFUSAL],
    [V4_REMOVE_OLD, V4_REMOVE],
    [V4_REMOVE, V4_REMOVE],
    [V4_VERIFY_OLD, V4_VERIFY],
    [V4_VERIFY, V4_VERIFY],
  ];
  for (const [raw, want] of cases) {
    const api = createHostUsersAccessApi('http://127.0.0.1:1', reply(raw));
    const err = await api.view().then(() => null, (e: Error) => e);
    assert.ok(err, raw);
    assert.equal(notDone(err), want, 'board path for: ' + raw);
  }
});
test('v4 L1: extra text with a path, a long prefix/suffix, or over 400 characters gives exactly the fallback', () => {
  for (const m of ['See /private/tmp/x: ' + V3_LEGACY, V3_LEGACY + ' in /Users/example/store.json', 'C:\\temp\\x ' + V3_LEGACY, '~/x ' + V3_LEGACY]) assert.equal(hostDisplayMessage(m), V3_FALLBACK, m);
  const long = 'x'.repeat(41);
  assert.equal(hostDisplayMessage(long + ' ' + V3_LEGACY), V3_FALLBACK, 'prefix over 40');
  assert.equal(hostDisplayMessage(V3_LEGACY + ' ' + long), V3_FALLBACK, 'suffix over 40');
  // The refusal pattern allows free text, so the length guard is the only limit here.
  const approval = 'Only the Admin can approve ';
  assert.equal(hostDisplayMessage(approval.padEnd(399, 'x') + '.'), V4_REFUSAL);
  assert.equal(hostDisplayMessage(approval.padEnd(400, 'x') + '.'), V3_FALLBACK);
  const big = 'Error: ' + V3_LEGACY + ' ' + 'y'.repeat(400);
  assert.ok(big.length > 400);
  assert.equal(hostDisplayMessage(big), V3_FALLBACK, 'over 400 characters in total');
  assert.equal(hostDisplayMessage('Error: ' + V3_LEGACY), V3_ADMIN, 'short prefix still maps');
});
test('v4 DR: four board lines gain an action step; old input and new output both map to the new output', () => {
  const pairs: [string, string][] = [
    ['Not allowed here.', "This action isn't allowed here. Open zeroOS as Admin on this computer."],
    ['Access ended. Data deletion is pending.', 'Access ended and data deletion is pending. Wait for deletion to finish before trying again.'],
    ['This request has expired.', 'This request has expired. Start a new request and try again.'],
    ['This request is not valid.', "This request isn't valid. Refresh and try again."],
  ];
  for (const [oldText, next] of pairs) {
    assert.equal(hostDisplayMessage(oldText), next, oldText);
    assert.equal(hostDisplayMessage(next), next, next);
  }
});

import { PasskeyCapacityRefusal } from './identity.js';
for (const [status, message, expected] of [
  [401, IDENTITY_UNAVAILABLE.noSession, 'Sign in to zeroOS as Admin on this computer, then try again.'],
  [403, MAC_ADMIN_ROUTE_REFUSAL, 'Your personal sign-in cannot open Users & Access. Open zeroOS as Admin on this computer.'],
  [409, new PasskeyCapacityRefusal('full').message, 'The account has 16 stored passkeys. Use an existing passkey. No invite was created.'],
] as const) {
  test('board action after ' + status + ' remains specific through both display passes', async () => {
    const request = async (_input: RequestInfo | URL, init?: RequestInit) => {
      assert.equal(init?.method ?? 'GET', status === 409 ? 'POST' : 'GET');
      if (status === 409) assert.equal(JSON.parse(String(init?.body)).action, 'invite');
      return Response.json({ok:false,error:{message}}, {status});
    };
    const api = createHostUsersAccessApi('http://127.0.0.1:1',request);
    await assert.rejects(status === 409 ? api.act({action:'invite'}) : api.view(), (error:unknown) => {
      assert.equal(notDone(error),expected);
      return true;
    });
    assert.equal(hostDisplayMessage(message + '\n/private/path'), V3_FALLBACK);
  });
}
