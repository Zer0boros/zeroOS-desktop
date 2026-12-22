import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { classifyIdentityRoute } from '../shared/contracts/identityRoutes.js';
import { createImportedSkills } from './importedSkills.js';
import { CONTENT_UI_ORIGIN, TRUSTED_UI_ORIGIN } from './requestGuard.js';
import { handleImportedSkills } from './routes/importedSkills.js';

const initialText = '---\nname: Board report\n---\n# Board report\nPut totals in a table.\n';
const pass = () => {};

function fixture(t: import('node:test').TestContext) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'zeroos-imported-skill-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const settings = path.join(root, 'settings'), selected = path.join(root, 'selected');
  fs.mkdirSync(settings, { mode: 0o700 });
  fs.mkdirSync(selected, { mode: 0o700 });
  const manifest = path.join(selected, 'SKILL.md'), script = path.join(selected, 'run.sh');
  fs.writeFileSync(manifest, initialText, { mode: 0o600 });
  fs.writeFileSync(script, 'SYNTHETIC_INVALID_SCRIPT_NEVER_READ_OR_RUN', { mode: 0o700 });
  let time = 0, pickerCalls = 0;
  const open = (pick = selected) => createImportedSkills({
    configurationDirectory: () => settings,
    protectedRoots: async () => [path.join(root, 'protected')],
    now: () => time,
    pickFolder: async () => {
      pickerCalls++;
      return { cancelled: false, path: pick };
    },
  });
  return {
    open, root, settings, selected, manifest, script, state: path.join(settings, 'imported-skills.json'),
    clock: (value: number) => { time = value; },
    pickerCalls: () => pickerCalls,
  };
}

test('import previews exact UTF-8 instructions then activates only the reviewed owner-bound snapshot', async t => {
  const f = fixture(t), store = f.open();
  const { preview } = await store.preview('owner', pass);
  assert.ok(preview);
  assert.equal(preview.name, 'Board report');
  assert.equal(preview.text, initialText);
  assert.deepEqual(preview.entries, ['SKILL.md', 'run.sh']);
  assert.equal(JSON.stringify(preview).includes(f.root), false);
  assert.equal(JSON.stringify(preview).includes('SYNTHETIC_INVALID_SCRIPT'), false);
  assert.equal(fs.existsSync(f.state), false);

  const activation = { action: 'activate', token: preview.token, sha256: preview.sha256 };
  await assert.rejects(store.change(activation, 'other', pass));
  await assert.rejects(store.change({ ...activation, unknown: true }, 'owner', pass));
  await assert.rejects(store.change({ ...activation, sha256: '0'.repeat(64) }, 'owner', pass));
  assert.deepEqual(store.list(pass), { skills: [] });

  fs.writeFileSync(f.manifest, '# Source edited after preview\n');
  preview.text = 'Client object was mutated after response';
  const checked = await store.change(activation, 'owner', pass);
  assert.deepEqual(checked.skills.map(({ name, enabled }) => ({ name, enabled })), [{ name: 'Board report', enabled: true }]);
  assert.equal(fs.statSync(f.state).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(f.state, 'utf8').includes(f.selected), false);
  await assert.rejects(store.change(activation, 'owner', pass));

  const reloaded = f.open();
  assert.deepEqual(reloaded.list(pass), checked);
  const used = await reloaded.select('Make a Word document.\nUse skill: Board report', pass);
  assert.ok(used);
  assert.equal(used.name, 'Board report');
  assert.equal(used.text, initialText);
  used.verify();
  const [{ id }] = checked.skills;
  await reloaded.change({ action: 'set-enabled', id, enabled: false }, 'owner', pass);
  assert.throws(used.verify, /changed while working/);
  await assert.rejects(reloaded.select('Use skill: Board report', pass), /not enabled/);
  await reloaded.change({ action: 'set-enabled', id, enabled: true }, 'owner', pass);
  assert.ok(await reloaded.select('Use skill: Board report', pass));
  await reloaded.change({ action: 'remove', id }, 'owner', pass);
  assert.deepEqual(reloaded.list(pass), { skills: [] });
  assert.equal(fs.readFileSync(f.manifest, 'utf8'), '# Source edited after preview\n');
  assert.equal(fs.readFileSync(f.script, 'utf8'), 'SYNTHETIC_INVALID_SCRIPT_NEVER_READ_OR_RUN');
});

test('preview bind refuses expired, switched settings and ended admissions without writing', async t => {
  const f = fixture(t), store = f.open();
  const refused = () => { throw Error('Revoked synthetic Admin admitted before picker.'); };
  await assert.rejects(store.preview('owner', refused), /Revoked/);
  assert.equal(f.pickerCalls(), 0);
  const initial = (await store.preview('owner', pass)).preview!;
  f.clock(3 * 60_000 + 1);
  await assert.rejects(store.change({ action: 'activate', token: initial.token, sha256: initial.sha256 }, 'owner', pass));
  const current = (await store.preview('owner', pass)).preview!;
  fs.renameSync(f.settings, f.settings + '-prior');
  fs.mkdirSync(f.settings, { mode: 0o700 });
  await assert.rejects(store.change({ action: 'activate', token: current.token, sha256: current.sha256 }, 'owner', pass));
  let checked = 0;
  await assert.rejects(store.preview('owner', () => {
    if (++checked > 1) refused();
  }), /Revoked/);
  assert.equal(fs.existsSync(f.state), false);
});

test('discard and a revoked final frontier leave no approved object', async t => {
  const f = fixture(t), store = f.open();
  const discarded = (await store.preview('owner', pass)).preview!;
  await store.change({ action: 'discard-preview', token: discarded.token }, 'owner', pass);
  await assert.rejects(store.change({ action: 'activate', token: discarded.token, sha256: discarded.sha256 }, 'owner', pass));
  const next = (await store.preview('owner', pass)).preview!;
  const denyAtPublish = () => {
    if (fs.readdirSync(f.settings).some(name => name.startsWith('imported-skills.json.tmp-'))) throw Error('Admin ended at publish.');
  };
  await assert.rejects(store.change({ action: 'activate', token: next.token, sha256: next.sha256 }, 'owner', denyAtPublish), /Admin ended at publish/);
  assert.deepEqual(fs.readdirSync(f.settings), []);
  const expireAtPublish = () => {
    if (fs.readdirSync(f.settings).some(name => name.startsWith('imported-skills.json.tmp-'))) f.clock(3 * 60_000 + 1);
  };
  await assert.rejects(store.change({ action: 'activate', token: next.token, sha256: next.sha256 }, 'owner', expireAtPublish), /Review the skill again/);
  assert.deepEqual(fs.readdirSync(f.settings), []);
});

test('folder, manifest and matching selection stay within closed inputs', async t => {
  const f = fixture(t), store = f.open();
  const outside = path.join(f.root, 'outside.md');
  fs.writeFileSync(outside, initialText, { mode: 0o600 });
  fs.unlinkSync(f.manifest);
  fs.symlinkSync(outside, f.manifest);
  await assert.rejects(store.preview('owner', pass), /regular UTF-8/);
  fs.unlinkSync(f.manifest);
  fs.linkSync(outside, f.manifest);
  await assert.rejects(store.preview('owner', pass), /regular UTF-8/);
  fs.unlinkSync(f.manifest);
  fs.writeFileSync(f.manifest, Buffer.alloc(8193, 0x41), { mode: 0o600 });
  await assert.rejects(store.preview('owner', pass), /regular UTF-8/);
  fs.writeFileSync(f.manifest, Buffer.from([0xc0, 0x80]));
  await assert.rejects(store.preview('owner', pass), /regular UTF-8/);
  fs.writeFileSync(f.manifest, initialText);
  const alias = path.join(f.root, 'alias');
  fs.symlinkSync(f.selected, alias);
  await assert.rejects(f.open(alias).preview('owner', pass), /regular UTF-8/);
  await assert.rejects(f.open(f.root).preview('owner', pass), /separate from zeroOS/);
  await assert.rejects(store.select('Use skill:\nBoard report', pass), /exact name/);
  await assert.rejects(store.select('Use skill: Board report\nUse skill: Board report', pass), /exact name/);
  await assert.rejects(store.select('Use skill: <script>alert(1)</script>', pass), /exact name/);
  assert.equal(await store.select('The phrase Use skill: Board report appears here.', pass), undefined);
});

test('case-insensitive aliases cannot expose a protected folder', async t => {
  const f = fixture(t), store = f.open();
  const protectedFolder = path.join(f.root, 'Protected');
  fs.mkdirSync(protectedFolder, { mode: 0o700 });
  fs.writeFileSync(path.join(protectedFolder, 'SKILL.md'), initialText, { mode: 0o600 });
  const alias = path.join(f.root, 'protected');
  if (fs.existsSync(alias)) {
    await assert.rejects(f.open(protectedFolder).preview('owner', pass), /separate from zeroOS/);
    await assert.rejects(f.open(path.join(f.root, 'SELECTED')).preview('owner', pass), /regular UTF-8/);
  } else {
    t.skip('Case-sensitive fixture volume.');
  }
  assert.deepEqual(store.list(pass), { skills: [] });
});

test('import route requires exact Admin path, live composed admission and Admin origin before reading the body', async () => {
  const url = new URL('http://127.0.0.1:8787/tools/imported-skills');
  assert.equal(classifyIdentityRoute('GET', url.pathname), 'admin');
  assert.equal(classifyIdentityRoute('POST', url.pathname), 'admin');
  assert.equal(classifyIdentityRoute('POST', url.pathname + '/other'), 'content');
  const res = {} as ServerResponse;
  let mark = 0;
  const responses: Array<{ status: number; body: unknown }> = [];
  const base = {
    res,
    url,
    sessionSecret: 'unused synthetic secret',
    sendJson: (_res: ServerResponse, status: number, body: unknown) => responses.push({ status, body }),
    readJson: async () => { throw Error('Unadmitted body must not be read'); },
    streamUpload: async () => { throw Error('Unexpected stream'); },
  };
  const request = (origin: string) => ({ headers: { origin }, method: 'POST' }) as IncomingMessage;
  assert.equal(await handleImportedSkills({ ...base, req: request(TRUSTED_UI_ORIGIN), checkUploadAdmission: pass }), true);
  const importedSkillAdmission = { owner: 'synthetic', check: () => { mark++; throw Error('Private diagnostic must not be disclosed'); } };
  assert.equal(await handleImportedSkills({ ...base, req: request(CONTENT_UI_ORIGIN), checkUploadAdmission: pass, importedSkillAdmission }), true);
  assert.equal(mark, 0);
  assert.equal(await handleImportedSkills({ ...base, req: request(TRUSTED_UI_ORIGIN), checkUploadAdmission: pass, importedSkillAdmission }), true);
  assert.equal(mark, 1);
  assert.deepEqual(responses.map(value => value.status), [403, 403, 409]);
  assert.equal(JSON.stringify(responses).includes('Private diagnostic'), false);
});
