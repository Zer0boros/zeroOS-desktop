import {readPublicGuardFiles} from './repository-privacy.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';

// RB3 guard: the compiled ZER0 pairing namespace is new for this build (every build starts fresh)
// and every source mirror agrees. Source files only; no keychain, signing or process is touched.
const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const one = (text, pattern, label) => {
  const found = [...text.matchAll(pattern)].map((match) => match[1]);
  assert.equal(found.length, 1, `${label}: expected exactly one definition, found ${found.length}`);
  return found[0];
};
// Earlier compiled preview namespaces (repo history and docs). A reused slot may already be occupied.
const USED = ['preview20261024a', 'preview20261025b', 'preview20261026p4', 'preview20261026p5', 'preview20261030rb','preview20261126coding','preview20261126apply'];
const PRODUCT = ['native/zer0/PreviewProfile.swift', 'native/zer0-key-helper/KeyHelperPolicy.swift', 'native/zeroos/PreviewBrowserProfile.swift', 'scripts/preview_identity.py'];

test('RB3 preview pairing namespace is new and identical in every source mirror', () => {
  const profile = read('native/zer0/PreviewProfile.swift');
  const policy = read('native/zer0-key-helper/KeyHelperPolicy.swift');
  const browser = read('native/zeroos/PreviewBrowserProfile.swift');
  const python = read('scripts/preview_identity.py');
  const marker = one(profile, /static let marker = "([^"]+)"/g, 'PreviewProfile.marker');
  assert.match(marker, /^preview\d{8}[a-z0-9]+$/);
  assert.ok(!USED.includes(marker), `marker ${marker} reuses an earlier compiled namespace`);
  const suffix = marker.slice('preview'.length);
  const expected = {
    namespace: `zeroos-p2-preview-${suffix}`,
    viewer: `local.zeroos.zer0.${marker}`,
    controller: `local.zeroos.controller.${marker}`,
    helper: `local.zeroos.zer0.keyhelper.${marker}`,
    service: `local.zeroos.zer0.pairing.${marker}.v3`,
    account: `zer0-${marker}-v1`,
  };
  // Swift controller/viewer profile.
  assert.equal(one(profile, /static let namespace = "([^"]+)"/g, 'PreviewProfile.namespace'), expected.namespace);
  assert.equal(one(profile, /static let viewer = "([^"]+)"/g, 'PreviewProfile.viewer'), expected.viewer);
  assert.equal(one(profile, /static let controller = "([^"]+)"/g, 'PreviewProfile.controller'), expected.controller);
  assert.equal(one(profile, /static let helper = "(local\.zeroos\.zer0\.keyhelper\.preview[^"]+)"/g, 'PreviewProfile.helper'), expected.helper);
  // Swift key helper (preview branch).
  assert.equal(one(policy, /static let helperIdentifier = "(local\.zeroos\.zer0\.keyhelper\.preview[^"]+)"/g, 'KHConstants.helperIdentifier'), expected.helper);
  assert.equal(one(policy, /static let service = "(local\.zeroos\.zer0\.pairing\.preview[^"]+)"/g, 'KHConstants.service'), expected.service);
  const peer = [...policy.matchAll(/\[\("(local\.zeroos\.zer0\.preview[^"]+)", "([^"]+)", true\)\]/g)];
  assert.equal(peer.length, 1, 'KHConstants.peers preview entry');
  assert.deepEqual([peer[0][1], peer[0][2]], [expected.viewer, expected.account]);
  assert.equal(one(policy, /info \[ZeroOSPreviewIdentity\] = \\"(preview[^\\]+)\\"/g, 'KHConstants.peerRequirement marker'), marker);
  // Swift browser profile marker.
  assert.equal(one(browser, /\\"profile\\":\\"(preview[^\\]+)\\"/g, 'PreviewBrowserProfile marker'), marker);
  // Python signing/packaging mirror.
  assert.equal(one(python, /^MARKER='([^']+)'$/gm, 'MARKER'), marker);
  assert.equal(one(python, /^NAMESPACE='([^']+)'$/gm, 'NAMESPACE'), expected.namespace);
  assert.equal(one(python, /^HELPER='([^']+)'$/gm, 'HELPER'), expected.helper);
  assert.equal(one(python, /^SERVICE='([^']+)'$/gm, 'SERVICE'), expected.service);
  assert.equal(one(python, /^ACCOUNT='([^']+)'$/gm, 'ACCOUNT'), expected.account);
  assert.equal(one(python, /'ZER0\.app':'([^']+)'/g, 'APPS ZER0'), expected.viewer);
  assert.equal(one(python, /\.app':'(local\.zeroos\.controller\.[^']+)'/g, 'APPS controller'), expected.controller);
});

test('no product source still names an earlier compiled namespace', () => {
  for (const file of PRODUCT) {
    const text = read(file);
    for (const used of USED) assert.ok(!text.includes(used.slice('preview'.length)), `${file} still contains ${used}`);
  }
});

// r2 (review L3): BUILD, the Swift/py test mirrors and any future file must follow the same marker.
const currentMarker = () => one(read('native/zer0/PreviewProfile.swift'), /static let marker = "([^"]+)"/g, 'PreviewProfile.marker');
// Test fixtures that may keep earlier (USED) namespaces as rejected or historical inputs. docs/ is history.
const FIXTURES = ['native/zer0-key-helper/tests/PreviewPolicyTests.swift', 'native/zer0/tests/PreviewClientTests.swift', 'native/zeroos/tests/PreviewBrowserProfileTests.swift', 'scripts/preview-identity.test.py', 'scripts/personal-preview.test.py', 'scripts/preview-namespace.test.mjs', 'scripts/coding-preview-first-use.test.py'];
const MIRROR_TESTS = ['native/zer0-key-helper/tests/PreviewPolicyTests.swift', 'native/zer0/tests/PreviewClientTests.swift', 'native/zeroos/tests/PreviewBrowserProfileTests.swift', 'native/zeroos/tests/PreviewRecoveryTests.swift', 'scripts/preview-identity.test.py', 'scripts/personal-preview.test.py'];

test('preview BUILD agrees in every source and test mirror', () => {
  const build = one(read('scripts/preview_identity.py'), /^BUILD='(\d{7})'$/gm, 'BUILD');
  const profile = [...read('native/zer0/PreviewProfile.swift').matchAll(/CFBundleVersion[^0-9\n]{0,30}?"(\d+)\\?"/g)].map((match) => match[1]);
  assert.equal(profile.length, 2, `PreviewProfile CFBundleVersion literals: ${profile.length}`);
  for (const value of profile) assert.equal(value, build, `PreviewProfile CFBundleVersion ${value} != BUILD ${build}`);
  assert.equal(one(read('native/zer0-key-helper/KeyHelperPolicy.swift'), /info \[CFBundleVersion\] = \\"(\d+)\\"/g, 'KHConstants.peerRequirement build'), build);
  assert.equal(one(read('native/zer0/tests/PreviewClientTests.swift'), /let valid:\[String:Any\] = \[[^\n]*?"CFBundleVersion":"(\d+)"/g, 'PreviewClientTests valid build'), build);
  const suffix = currentMarker().slice('preview'.length);
  assert.equal(one(read('scripts/personal-preview.test.py'), new RegExp(`'buildVersion':'(\\d+)','identity':\\{'scope':'preview','namespace':'zeroos-p2-preview-${suffix}'`, 'g'), 'personal-preview build'), build);
});

test('every file naming a dated preview namespace uses the current one (generic scan)', async () => {
  const marker = currentMarker();
  const suffix = marker.slice('preview'.length);
  for (const file of MIRROR_TESTS) assert.ok(read(file).includes(suffix), `${file} no longer mirrors ${marker}`);
  const entries = await readPublicGuardFiles(root);
  const packaged = entries && new Map(entries);
  const files = packaged ? packaged.keys() : execFileSync('git', ['ls-files', '-z'], {cwd: root, maxBuffer: 64 * 1024 * 1024}).toString().split('\0').filter(Boolean);
  let scanned = 0;
  for (const file of files) {
    if (file.startsWith('docs/') || (!packaged && !fs.existsSync(path.join(root, file)))) continue;
    const text = packaged ? packaged.get(file).toString('utf8') : read(file);
    for (const match of text.matchAll(/preview-?(20\d{6}[a-z][a-z0-9]*)/g)) {
      scanned += 1;
      if (match[1] === suffix) continue;
      if (['20261126outcome','20261210first'].includes(match[1]) && ['scripts/preview_identity.py','scripts/coding-preview-first-use.test.py','scripts/preview-namespace.test.mjs'].includes(file)) continue;
      assert.ok(FIXTURES.includes(file), `${file} names preview namespace ${match[1]}; only ${suffix} is allowed outside docs/ and test fixtures`);
      assert.ok(USED.includes(`preview${match[1]}`), `${file} fixture names unknown preview namespace ${match[1]}`);
    }
  }
  assert.ok(scanned > 0, 'generic scan found no preview namespace at all');
});
