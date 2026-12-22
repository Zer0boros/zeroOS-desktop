import ts from 'typescript';
import {runInNewContext} from 'node:vm';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, chmodSync,
  truncateSync, readFileSync, copyFileSync, existsSync, utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fingerprintOmlxResources, inspectOmlxModel, parseOmlxReadiness, preparePackagedOmlxLaunch,
  externalOmlxAppPath, externalOmlxVersion, sweepStaleOmlxState, verifiedLaunch, verifyOmlxHelpers, verifyBootstrapMembers} from './nativeLaunch.js';

function fixture(t: {after(fn: () => void): void}) {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'zeroos-omlx-source-test-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

test('oMLX packaged projection digest is stable and detects one changed file, mode or link escape', async t => {
  const dir = fixture(t);
  const resources = path.join(dir, 'Resources');
  mkdirSync(resources, {mode: 0o700});
  for (const name of ['Python', 'omlx', 'omlx_web']) {
    const folder = path.join(resources, name);
    mkdirSync(folder, {mode: 0o755});
    chmodSync(folder, 0o755);
  }
  const payload = path.join(resources, 'Python/pin');
  writeFileSync(payload, 'abc', {mode: 0o644});
  chmodSync(payload, 0o644);
  symlinkSync('../Python/pin', path.join(resources, 'omlx/link'));
  const first = await fingerprintOmlxResources(resources);
  assert.equal(first.entries, 5);
  assert.equal(first.bytes, 3);
  assert.equal(first.sha256, 'd5875e54eafbf125e6cc980289888cb03a132f16fbeb566a34d95bece789455e');
  assert.deepEqual(first, await fingerprintOmlxResources(resources));
  writeFileSync(payload, 'xyz');
  assert.notEqual(first.sha256, (await fingerprintOmlxResources(resources)).sha256);
  chmodSync(payload, 0o666);
  await assert.rejects(fingerprintOmlxResources(resources), /Packaged Coding inference is unavailable/);
  chmodSync(payload, 0o644);
  writeFileSync(path.join(dir, 'outside'), 'abc');
  symlinkSync('../../outside', path.join(resources, 'omlx_web/escape'));
  await assert.rejects(fingerprintOmlxResources(resources), /Packaged Coding inference is unavailable/);
  const abort = AbortSignal.abort(new Error('stop source preflight'));
  await assert.rejects(fingerprintOmlxResources(resources, abort), /stop source preflight/);
});

test('weight accounting follows only the exact verified revision and its original local Hub blobs', t => {
  const root = fixture(t);
  const snapshot = 'a'.repeat(40);
  const model = path.join(root, 'snapshots', snapshot);
  mkdirSync(model, {recursive: true});
  mkdirSync(path.join(root, 'blobs'));
  writeFileSync(path.join(model, 'config.json'), '{}');
  writeFileSync(path.join(model, 'model-00001-of-00002.safetensors'), 'abc');
  const blob = path.join(root, 'blobs', 'b'.repeat(64));
  writeFileSync(blob, 'defg');
  symlinkSync(path.relative(model, blob), path.join(model, 'model-00002-of-00002.safetensors'));
  const request = {modelPath: model, modelSnapshot: snapshot};
  assert.equal(inspectOmlxModel(request).weightsGiB, 7 / 1024 ** 3);
  assert.throws(() => inspectOmlxModel({...request, modelSnapshot: 'b'.repeat(40)}));
  symlinkSync('../outside.safetensors', path.join(model, 'extra.safetensors'));
  assert.throws(() => inspectOmlxModel(request));
  rmSync(path.join(model, 'extra.safetensors'));
  truncateSync(blob, 15 * 1024 ** 3);
  assert.throws(() => inspectOmlxModel(request, 14));
  assert.ok(inspectOmlxModel(request, 168).weightsGiB >= 15);
  for (const limit of [NaN, 0, -1, 14.5, 1025]) {
    assert.throws(() => inspectOmlxModel(request, limit));
  }
});

test('a verified named model folder requires the explicit approved-directory path', t => {
  const root = fixture(t);
  const model = path.join(root, 'local-model');
  mkdirSync(model);
  writeFileSync(path.join(model, 'config.json'), '{}');
  writeFileSync(path.join(model, 'model.safetensors'), 'weights');
  const request = {modelPath: model, modelSnapshot: 'c'.repeat(40)};
  assert.throws(() => inspectOmlxModel(request));
  assert.equal(inspectOmlxModel({...request, approvedDirectory:true}).weightsGiB, 7 / 1024 ** 3);
  writeFileSync(path.join(root, 'outside'), 'external');
  symlinkSync('../outside', path.join(model, 'tokenizer.json'));
  assert.throws(() => inspectOmlxModel({...request, approvedDirectory:true}));
});

test('readiness cannot advertise a foreign host, version, port or extra content', () => {
  const frame = {host: '127.0.0.1', port: 45079, version: '0.8.2'};
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
  assert.deepEqual(parseOmlxReadiness(encode(frame)), frame);
  for (const patch of [{host: 'localhost'}, {host: '0.0.0.0'}, {port: 80}, {port: 65_536}, {version: '0.8.3'}, {key: 'refuse'}]) {
    assert.throws(() => parseOmlxReadiness(encode({...frame, ...patch})));
  }
  assert.throws(() => parseOmlxReadiness(Buffer.from([0xc0])));
});

test('exact helper hashes prevent weakening Seatbelt even when edited bytes keep the same size', t => {
  const root = fixture(t);
  const files = ['launch-bound.py', 'managedService.py', 'managedService.sb', 'managedGrammar.py', 'modelPin.py'];
  for (const name of files) copyFileSync(new URL(name, import.meta.url), path.join(root, name));
  assert.deepEqual(verifyOmlxHelpers(root), files.map(name => path.join(root, name)));
  const profile = path.join(root, 'managedService.sb');
  const contents = readFileSync(profile, 'utf8');
  const changed = contents.replace('(deny network-outbound)', '(allow network-outbound)');
  assert.notEqual(changed, contents);
  writeFileSync(profile, changed.slice(0, -1));
  assert.equal(readFileSync(profile).length, Buffer.byteLength(contents));
  assert.throws(() => verifyOmlxHelpers(root));
});

test('int-b69190 O-S1: the worker Seatbelt profile is deny-default with no broad file, network or Mach allow', () => {
  const profile = readFileSync(new URL('managedService.sb', import.meta.url), 'utf8').replace(/;.*$/gm, '');
  assert.match(profile, /^\(version 1\)\s*\(deny default\)/);
  assert.doesNotMatch(profile, /\(allow default\)/);
  assert.doesNotMatch(profile, /\(allow (?:file-read\*|file-write\*|mach-lookup|network\*|network-outbound|network-bind|process-fork)\s*\)/,
    'no unfiltered read, write, Mach, network or fork allow');
  assert.match(profile, /\(deny network-outbound\)/);
  assert.match(profile, /\(deny process-fork\)/);
  // 2430672: the installed app's Resources tree is the only read+map-executable root besides sealed system libraries;
  // exec is the one interpreter literal inside it; writes only the private state.
  assert.match(profile, /\(allow process-exec \(literal \(param "OMLX_INTERPRETER"\)\)\)/);
  assert.doesNotMatch(profile, /\(allow process-exec[^\n]*subpath/);
  assert.match(profile, /\(allow file-read\* file-write\* \(subpath \(param "OMLX_STATE"\)\)\)/);
  assert.equal([...profile.matchAll(/file-write\*/g)].length, 1, 'one write rule');
  for (const name of ['OMLX_INTERPRETER', 'OMLX_RESOURCES', 'OMLX_SERVICE', 'OMLX_MODEL', 'OMLX_STATE']) {
    assert.match(profile, new RegExp(`\\(param "${name}"\\)`), name);
  }
  const launcher = readFileSync(new URL('launch-bound.py', import.meta.url), 'utf8');
  for (const name of ['OMLX_INTERPRETER', 'OMLX_RESOURCES', 'OMLX_SERVICE', 'OMLX_MODEL', 'OMLX_STATE']) {
    assert.match(launcher, new RegExp(`"${name}=`), 'launch-bound.py passes ' + name);
  }
});

test('int-b69190 O-N1: supervisor-start sweep removes only stale owned zeroos-omlx-* folders, never links or live ones', t => {
  const dir = fixture(t);
  const old = (Date.now() - 3_600_000) / 1000;
  const make = (name: string, mode = 0o700, aged = true) => {
    const full = path.join(dir, name); mkdirSync(full); writeFileSync(path.join(full, 'state'), 'x'); chmodSync(full, mode);
    if (aged) utimesSync(full, old, old); return full;
  };
  const stale = make('zeroos-omlx-AbC123');
  const inner = make('zeroos-omlx-Inner1');
  const outside = path.join(dir, 'outside'); mkdirSync(outside); writeFileSync(path.join(outside, 'keep'), 'keep');
  symlinkSync(outside, path.join(inner, 'link')); utimesSync(inner, old, old);
  const fresh = make('zeroos-omlx-Fresh1', 0o700, false);
  const live = make('zeroos-omlx-Live01');
  const open = make('zeroos-omlx-Mode77', 0o755);
  const longer = make('zeroos-omlx-TooLong1');
  const foreign = make('other-zeroos-omlx-x');
  symlinkSync(outside, path.join(dir, 'zeroos-omlx-LiNk01'));
  writeFileSync(path.join(dir, 'zeroos-omlx-FiLe01'), 'file');
  const result = sweepStaleOmlxState({dir, live: new Set([live])});
  assert.equal(existsSync(stale), false);
  assert.equal(existsSync(inner), false);
  assert.equal(readFileSync(path.join(outside, 'keep'), 'utf8'), 'keep', 'a link inside a swept folder is not followed');
  for (const kept of [fresh, live, open, longer, foreign, path.join(dir, 'zeroos-omlx-LiNk01'), path.join(dir, 'zeroos-omlx-FiLe01')])
    assert.equal(existsSync(kept), true, kept);
  assert.equal(result.removed, 2);
  assert.deepEqual(sweepStaleOmlxState({dir: path.join(dir, 'missing')}), {removed: 0, kept: 0});
  const supervisor = readFileSync(new URL('../supervisor.ts', import.meta.url), 'utf8');
  assert.match(supervisor, /preStep = "runtime-stop";\n {4}await stopCodingOmlx\(\);\n {4}await modelSelectionLifecycle\?\.stopWorkers\(\);\n[^\n]*\n {4}sweepStaleOmlxState\(\);/, 'sweep runs at start only after the owned workers stopped');
});

test('the checkout is ineligible even with a caller-selected model and honors caller cancellation', async () => {
  const input = {modelPath: '/unused/model', modelFingerprint: 'a'.repeat(64), slots: 1, memoryGiB: 12};
  assert.equal(await preparePackagedOmlxLaunch(input), undefined);
  const check = () => { throw new Error('existing owner denied'); };
  await assert.rejects(preparePackagedOmlxLaunch({...input, check}), /existing owner denied/);
  await assert.rejects(preparePackagedOmlxLaunch({...input, signal: AbortSignal.abort(new Error('stopped'))}), /stopped/);
});

test('external app discovery defaults to Applications and refuses noncanonical overrides', () => {
  assert.equal(externalOmlxAppPath({}), '/Applications/oMLX.app');
  assert.equal(externalOmlxAppPath({ZEROOS_OMLX_APP_PATH:'/private/tmp/external proof/oMLX.app'}), '/private/tmp/external proof/oMLX.app');
  for (const override of ['', 'oMLX.app', '/A/../A/oMLX.app', '/A/oMLX.app/', '/A/oMLX.app\n', '/A/oMLX.bin']) {
    assert.equal(externalOmlxAppPath({ZEROOS_OMLX_APP_PATH:override}), undefined);
  }
});

test('a missing app or wrong-version installation is not presented as installed', async t => {
  const root = fixture(t);
  const before = process.env.ZEROOS_OMLX_APP_PATH;
  t.after(() => {
    if (before === undefined) delete process.env.ZEROOS_OMLX_APP_PATH;
    else process.env.ZEROOS_OMLX_APP_PATH = before;
  });
  process.env.ZEROOS_OMLX_APP_PATH = path.join(root, 'oMLX.app');
  assert.equal(await externalOmlxVersion(), null);
  const contents = path.join(process.env.ZEROOS_OMLX_APP_PATH, 'Contents');
  const bin = path.join(contents, 'Resources/Python/cpython-3.11/bin');
  const signature = path.join(contents, '_CodeSignature');
  mkdirSync(bin, {recursive:true});
  mkdirSync(signature);
  writeFileSync(path.join(bin, 'python3.11'), 'unverified', {mode:0o755});
  const seal = path.join(signature, 'CodeResources');
  writeFileSync(seal, '');
  truncateSync(seal, 18_276_192);
  writeFileSync(path.join(contents, 'Info.plist'), '<plist><dict><key>CFBundleShortVersionString</key><string>0.8.3</string></dict></plist>');
  assert.equal(await externalOmlxVersion(), null);
});

test('an aborted verification stays owned until it settles and launches no model', async () => {
  const parent = new AbortController();
  let started = false, settled = false;
  let finish!: () => void;
  const barrier = new Promise<void>(resolve => { finish = resolve; });
  const worker = verifiedLaunch(async signal => {
    started = true;
    await barrier;
    signal.throwIfAborted();
    throw Error('Unexpected model launch.');
  }, parent.signal);
  const rejected = assert.rejects(worker.ready, {name:'AbortError'});
  void worker.exited.then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(started, true);
  parent.abort();
  await Promise.resolve();
  assert.equal(settled, false);
  finish();
  await rejected;
  await worker.exited;
  assert.equal(settled, true);
});

test('oMLX checks all three signed bootstrap executable pins at launch', async t => {
  const root = fixture(t);
  const names = ['bin/python3.12', 'Python', 'Resources/Python.app/Contents/MacOS/Python'];
  const pins = names.map(name => createHash('sha256').update(name).digest('hex')).join(',');
  for (const name of names) {
    mkdirSync(path.dirname(path.join(root, name)), {recursive:true});
    writeFileSync(path.join(root, name), name, {mode:0o755});
  }
  await verifyBootstrapMembers(root, pins);
  await assert.rejects(verifyBootstrapMembers(root, undefined));
  for (const name of names) {
    writeFileSync(path.join(root, name), 'changed');
    await assert.rejects(verifyBootstrapMembers(root, pins));
    writeFileSync(path.join(root, name), name);
  }
});

test('the packaged launch awaits the interpreter pins before spawning its child', () => {
  const source = ts.createSourceFile('nativeLaunch.ts', readFileSync(new URL('./nativeLaunch.ts', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest, true);
  const preparation = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'preparePackagedOmlxLaunch');
  assert.ok(preparation);
  const events: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      if (node.expression.text === 'verifyBootstrapMembers') {
        assert.ok(ts.isAwaitExpression(node.parent));
        assert.equal(node.arguments[1]?.getText(source), 'launchPythonPins');
        events.push('verified');
      }
      if (node.expression.text === 'launchOwned') events.push('spawn');
    }
    ts.forEachChild(node, visit);
  }
  visit(preparation);
  assert.deepEqual(events, ['verified', 'spawn']);
});

test('packaged launch refuses a changed interpreter before starting the worker', async t => {
  const root = fixture(t);
  const version = path.join(root, 'runtime/python/Python.framework/Versions/3.12');
  const members = ['bin/python3.12', 'Python', 'Resources/Python.app/Contents/MacOS/Python'];
  const pins = members.map(name => createHash('sha256').update(name).digest('hex')).join(',');
  for (const name of members) {
    mkdirSync(path.dirname(path.join(version, name)), {recursive:true});
    writeFileSync(path.join(version, name), name, {mode:0o755});
  }

  // Run the production callback, including its error handling, with a synthetic
  // model and app. Keep the actual three-file verifier; count child launches.
  const source = ts.createSourceFile('nativeLaunch.ts', readFileSync(new URL('./nativeLaunch.ts', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest, true);
  const callbacks: ts.ArrowFunction[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'verifiedLaunch'
      && ts.isArrowFunction(node.arguments[0])) callbacks.push(node.arguments[0]);
    ts.forEachChild(node, visit);
  }
  ts.forEachChild(source, visit);
  assert.equal(callbacks.length, 1);
  let launches = 0;
  const launch = runInNewContext('(' + callbacks[0].getText(source) + ')', {
    RELEASE_ROOT: root, RELEASE_PYTHON: 'fixture', launchPythonPins: pins, verifyBootstrapMembers, path, Buffer,
    verifyExternalApp: async () => ({sourceAvailable: () => true}), app: {}, check() {},
    SOURCE: root, verifyOmlxHelpers: () => [], sameStat: () => true, bootstrap: {}, ownedPath: () => ({}),
    hashRegular: async () => 'fixture', release: {bootstrapPythonSha256:'fixture'}, checkModel() {},
    model: {files:[]}, input: {}, request: {}, launchOwned() { launches++; return {}; },
  }) as (signal: AbortSignal) => Promise<unknown>;
  const signal = new AbortController().signal;
  await launch(signal);
  assert.equal(launches, 1);
  for (const member of members) {
    writeFileSync(path.join(version, member), 'changed');
    await assert.rejects(launch(signal), /Packaged Coding inference is unavailable/);
    assert.equal(launches, 1);
    writeFileSync(path.join(version, member), member);
  }
});
