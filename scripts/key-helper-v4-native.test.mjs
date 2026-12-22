import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const home = os.homedir();
if (process.platform === 'darwin') {
  assert.match(home, /^\/private\/tmp\/zeroos-validate-safe-[^/]+\/home$/);
  const root = path.dirname(home);
  assert.equal(fs.realpathSync(process.env.TMPDIR), path.join(root, 'tmp'));
  for (const kind of ['CONFIG', 'DATA', 'CACHE', 'STATE']) {
    assert.equal(fs.realpathSync(process.env[`XDG_${kind}_HOME`]), path.join(root, `xdg-${kind.toLowerCase()}`));
  }
}

function swift(args, temp) {
  const childHome = path.join(temp, 'home');
  const childTmp = path.join(temp, 'tmp');
  fs.mkdirSync(childHome, {recursive:true});
  fs.mkdirSync(childTmp, {recursive:true});
  return spawnSync('/usr/bin/xcrun', args, {
    encoding:'utf8', timeout:90000, env:{HOME:childHome, TMPDIR:childTmp, PATH:'/usr/bin:/bin', LC_ALL:'C'},
  });
}

const repo = path.resolve(import.meta.dirname, '..');
const helper = 'native/zer0-key-helper';
const sources = [
  'KeyHelperPolicy.swift', 'KeyHelperKeychain.swift', 'v4/KeyHelperV4Policy.swift',
  'v4/KeyHelperV4Process.swift', 'v4/KeyHelperV4Observation.swift', 'v4/main.swift',
].map(file => path.join(repo, helper, file));
const config = [
  'enum KHV4ReleaseConfiguration {',
  '  static let helperGeneration = 4',
  '  static let helperIdentifier = "local.zeroos.zer0.keyhelper"',
  '  static let teamID = "FIXTUREABC"',
  '  static let peerIdentifier = "local.zeroos.zer0.development"',
  '  static let minimumPeerBuild = "9"',
  '}',
].join('\n');

test('native v4 process typechecks only with an explicit compile configuration', { skip: process.platform !== 'darwin' }, () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 's4-compile-'));
  try {
    sources.forEach(file => assert.ok(fs.existsSync(file), path.relative(repo, file)));
    const f = path.join(temp, 'ReleaseConfiguration.swift');
    fs.writeFileSync(f, config);
    const args = ['swiftc', '-typecheck', '-D', 'ZEROOS_KEY_HELPER_V4',
      '-swift-version', '5', '-target', 'arm64-apple-macos13.0', '-suppress-warnings',
      '-module-cache-path', path.join(temp, 'cache'), ...sources];
    const compile = extra => swift([...args, ...extra], temp);
    const good = compile([f]);
    assert.equal(good.status, 0, good.stderr);
    const missing = compile([]);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /cannot find 'KHV4ReleaseConfiguration'/);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('native v4 process loop authenticates the connection and every memory-only request', { skip: process.platform !== 'darwin' }, () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 's4-policy-'));
  try {
    const script = path.join(temp, 'fixture.swift');
    const parts = [sources[0], sources[2], sources[3], path.join(repo, helper, 'tests/KeyHelperV4ProcessTests.swift')];
    fs.writeFileSync(script, [...parts.map(p => fs.readFileSync(p, 'utf8')), 'try KHV4ProcessTests.run()'].join('\n'));
    const result = swift(['swift', '-swift-version', '5', '-D', 'ZEROOS_KEY_HELPER_V4',
      '-module-cache-path', path.join(temp, 'cache'), script], temp);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'v4 process contract passed');
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('shared Keychain backend still typechecks in generation-3 and preview targets', { skip: process.platform !== 'darwin' }, () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 's4-legacy-'));
  try {
    for (const flags of [[], ['-D', 'ZEROOS_PREVIEW']]) {
      const result = swift([
        'swiftc', '-typecheck', '-swift-version', '5', '-target', 'arm64-apple-macos13.0',
        '-suppress-warnings', '-module-cache-path', path.join(temp, 'cache'), ...flags,
        ...['KeyHelperPolicy.swift', 'KeyHelperKeychain.swift', 'KeyHelperPeer.swift', 'main.swift']
          .map(name => path.join(repo, helper, name)),
      ], temp);
      assert.equal(result.status, 0, result.stderr);
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('native observations, v4 fixed namespace and store ACL match the reviewed role', () => {
  const [keychain, observer, entry] = [sources[1], sources[4], sources[5]].map(p => fs.readFileSync(p, 'utf8'));
  const strictChecks = observer.match(/SecCodeCheckValidity\([^\n]+/g);
  assert.equal(strictChecks?.length, 1);
  assert.match(strictChecks[0], /SecCodeCheckValidity\(code, SecCSFlags\(rawValue: kSecCSStrictValidate\), requirement\) == errSecSuccess/);
  assert.match(observer, /realUID:\s*token\.val\.3,\s*effectiveUID:\s*token\.val\.1/);
  assert.match(observer, /pid:\s*Int32\(bitPattern: token\.val\.5\),\s*pidVersion:\s*Int32\(bitPattern: token\.val\.7\)/);
  assert.match(observer, /satisfies: requirement\(me\)/);
  assert.match(observer, /satisfies: requirement\(live\)/);
  const v4Init = keychain.split('init(officialV4: Void) {')[1]?.split('}')[0] ?? '';
  assert.match(v4Init, /self\.account = KHV4BuildPolicy\.account\b/);
  assert.match(v4Init, /self\.service = KHV4BuildPolicy\.service\b/);
  assert.match(entry, /KHV4ReleaseConfiguration\.helperGeneration == 4,/);
  assert.match(entry, /KHV4ReleaseConfiguration\.helperIdentifier == KHV4BuildPolicy\.helperIdentifier,/);
  assert.match(entry, /openBackend: \{ _, _ in KHKeychainBackend\(officialV4: \(\)\) \}/);
  const add = keychain.split('func add(_ data: Data) -> KHItemStatus {')[1]?.split('\n    }')[0] ?? '';
  assert.match(add, /KHKeychainBackend\.restrict\(access, to: me, label: label\) else \{ return \.failed \}[\s\S]+SecItemAdd\(/);
});

test('native compiler refuses incompatible official, preview, legacy and memory entry combinations', {skip: process.platform !== 'darwin'}, () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 's4-roles-'));
  try {
    const generated = path.join(temp, 'ReleaseConfiguration.swift');
    fs.writeFileSync(generated, config);
    const dir = path.join(repo, helper);
    const v4 = ['-D','ZEROOS_KEY_HELPER_V4'];
    const legacy = [sources[0],sources[1],sources[2],path.join(dir, 'KeyHelperPeer.swift'),path.join(dir, 'main.swift')];
    const cases = [
      ['preview official', [...v4,'-D','ZEROOS_PREVIEW'], sources, /dedicated official helper target/],
      ['official without v4', [], sources, /requires its v4 access policy|dedicated official helper target/],
      ['legacy with v4', v4, legacy, /incorrect argument label|extra argument|cannot convert value/],
      ['legacy with native observer', v4, [...legacy,sources[3],sources[4]], /incorrect argument label|extra argument|cannot convert value/],
      ['memory with official entry', v4, [...sources,path.join(dir,'tests/KeyHelperV4MemoryTests.swift')], /main.*attribute cannot be used in a module that contains top-level code/],
    ];
    for (const [label, flags, files, expected] of cases) {
      const result = swift(['swiftc','-typecheck','-swift-version','5','-suppress-warnings','-target','arm64-apple-macos13.0',
        '-module-cache-path',path.join(temp,'cache'),...flags,...files,generated],temp);
      assert.notEqual(result.status, 0, label);
      assert.match(result.stderr, expected, label + ': '+result.stderr);
    }
  } finally { fs.rmSync(temp,{recursive:true,force:true}); }
});
