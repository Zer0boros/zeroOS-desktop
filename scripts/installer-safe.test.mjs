import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test as nodeTest } from 'node:test';
import { issuerBuildFixtures, routineInstallerEnds, routineInstallerGroups } from './validation-network.mjs';
import { stageMaintenanceApiFixture } from './stage-maintenance-api-fixture.mjs';

// When the phase deadline terminates this file, Node's process-isolated runner drops the results of
// tests that already finished. Write one direct, unbuffered stderr line before and after every test so a
// timed-out phase still records which fixture was running and how long each finished one took.
// Assertions, deadlines and results are unchanged; every test body here is synchronous.
function test(name, ...rest) {
  if (part >= 0) {
    const index = routineIndex++;
    const start = routineInstallerEnds[part - 1] ?? 0;
    const end = routineInstallerEnds[part] ?? Infinity;
    if (index < start || index >= end) return;
  }
  const body = rest.pop();
  return nodeTest(name, ...rest, (context) => {
    const started = Date.now();
    fs.writeSync(2, `installer-safe progress: start ${name}\n`);
    let outcome = 'fail';
    try {
      const result = body(context);
      outcome = 'pass';
      return result;
    } finally {
      fs.writeSync(2, `installer-safe progress: ${outcome} ${name} (${Date.now() - started}ms)\n`);
    }
  });
}

// Native cases use only signed test binaries, disposable volumes and unique job labels.
const home = os.homedir();
assert.match(home, /^\/private\/tmp\/zeroos-validate-safe-[^/]+\/home$/);
const root = path.dirname(home);
const env = { HOME: home, TMPDIR: process.env.TMPDIR, PATH: '/usr/bin:/bin' };
assert.equal(fs.realpathSync(env.TMPDIR), path.join(root, 'tmp'));
for (const kind of ['CONFIG', 'DATA', 'CACHE', 'STATE']) {
  const name = `XDG_${kind}_HOME`;
  const directory = path.join(root, `xdg-${kind.toLowerCase()}`);
  assert.equal(fs.realpathSync(process.env[name]), directory);
  env[name] = directory;
}

const repository = path.resolve(import.meta.dirname, '..');
// Bound the routine phases without changing direct full-suite runs or native groups.
const requested = process.env.ZEROOS_VALIDATE_INSTALLER_GROUP ?? 'routine';
const part = Object.values(routineInstallerGroups).indexOf(requested);
const testGroup = part < 0 ? requested : 'routine';
let routineIndex = 0;
assert.ok(['routine', 'production-issuer', 'installed-api', 'storage', 'native-launchd', 'packaged-update'].includes(testGroup));
const routine = testGroup === 'routine';
const storage = testGroup === 'storage';
const native = testGroup === 'native-launchd';
const runFixture = [
  'import runpy, sys',
  'sys.path.insert(0, "scripts")',
  'sys.argv = sys.argv[1:] + ["-v"]',
  'runpy.run_path(sys.argv[0], run_name="__main__")',
].join('\n');

// The source ZIP deliberately omits Git and the excluded working documents. Only a
// full checkout can attest the five assertions over its original tracked paths.
const isSourcePackage = !fs.existsSync(path.join(repository, '.git')) &&
  fs.statSync(path.join(repository, '.zeroos-source-package'), { throwIfNoEntry: false })?.isFile();
const packagedDocsCases = [
  'Pins', 'Assembly', 'SourcePackage',
  'Readme.test_link_forms_are_all_scanned', 'Readme.test_shipped_security_docs_do_not_name_excluded_docs',
  'HomePaths.test_allowlist_is_pinned_and_never_holds_the_running_account',
  'HomePaths.test_scanner_catches_escaped_and_encoded_forms',
  'HomePaths.test_scanner_catches_a_planted_home_path_and_skips_not_shipped',
];
// 206: the two RealTree checks read the Git tree; a source package keeps the papers but has no Git.
const packagedPaperCases = ['Predicate', 'Assembly'];
// A skip or count change in these fixtures must fail the routine suite.
const exactFixtures = [
  ['installer-official-package', 36],
  ...issuerBuildFixtures,
  ['installer-image-repack', 2],
  ['installer-signing-environment', 6],
  ['personal-access', 35],
  ['installer-image-build-inventory', 21],
  ['installer-release-command', 87],
  ['installer-release-inputs', 32],
  ['installer-store-versions', 9],
  ['installer-release-publication', 78],
  // Allow the benchmark to report whether the scan met its own one-minute target.
  ['installer-privacy-census', 33, 150_000],
  ['installer-signature-names', 8],
  ['installer-signature-trailer', 2],
  ['installer-build-preflight', 10],
  ['root-notes-out-of-build', 6],
  ['harness-out-of-build', 6],
  ['docs-out-of-build', isSourcePackage ? 12 : 17],
  ['internal-papers-out-of-build', isSourcePackage ? 4 : 6],
  ['portable-restore-seed', 9],
  ['identity-format-v11', 7],
  ['zeroos-dns', 24],
];
const exactCounts = new Set(exactFixtures.map(([fixture]) => fixture));
for (const [fixture, minimum, timeout = 60_000, group = 'routine', suite] of [
  ...exactFixtures,
  ['reports-out-of-build', 8],
  ['installer-plan', 21],
  ['installer-transaction', 62],
  ['installer-rollback-retention', 11],
  ['installer-retained-sets', 15],
  ['installer-retention', 34, 180_000],
  ['installer-used-release-payloads', 26, 90_000],
  ['installer-checkpoint-expiry', 18, 90_000],
  ['installer-cutover-dispatch', 20],
  ['installer-finder', 15],
  ['launcher-release-helpers', 21],
  ['backup-interpreter', 9],
  ['installer-fresh', 45],
  ['installer-fresh-apply-anchor', 10],
  ['installer-fresh-coordinator', 112, 150_000],
  ['installer-official-helper-runtime', 5],
  ['installer-image-build-boundary', 23],
  ['installer-s4-emitter', 32],
  ['installer-dependency-members', 19],
  ['installer-s4-continuity', 11],
  ['installer-official-route-boundary', 80, 180_000],
  ['installer-official-route', 4],
  ['installer-official-helper-pin', 19],
  ['installer-package-form', 24],
  ['installer-release-description', 23],
  ['installer-69203-start-copy', 14],
  ['installer-release-engine', 8],
  ['installer-stage4-apps', 29, 270_000],
  ['installer-private-der', 9],
  ['installer-private-pem', 8],
  ['installer-privacy-diagnostics', 7],
  ['installer-image-privacy', 21],
  ['installer-document-reader', 12],
  ['n289-controls', 1],
  ['n289-boundary', 2],
  ['n294-first-party', 1],
  ['installer-enrolled-history', 21],
  ['installer-start-fence', 4],
  ['installer-starting-release', 15],
  ['installer-update-scope', 20],
  ['installer-enrolled-delivery', 62],
  ['installer-enrolled-reopen', 33],
  ['installer-model-library-selection', 12],
  ['installer-enrollment-reader', 3],
  ['installer-update-matched-checkpoint', 4],
  ['installer-public-finder-check', 45],
  ['installer-public-macos', 7],
  ['installer-public-update', 18, 120_000],
  ['installer-public-install-cancel', 15, 120_000],
  ['installer-update-switch', 6, 120_000],
  ['installer-public-delivery-binding', 26],
  ['installer-public-chooser', 60],
  ['login-binding', 13],
  ['workspace-reserved', 5],
  ['installer-data-folder', 22, 180_000],
  ['installer-login-policy', 8],
  ['installer-login-policy-static', 3],
  ['installer-update-policy', 13],
  ['installer-engine-floor', 9],
  ['installer-fresh-engine-floor', 21],
  ['installer-update-engine-floor', 24],
  ['installer-initial-floor', 13],
  ['installer-floor-history', 14],
  ['installer-floor-admission', 20],
  ['installer-apps-update-admission', 28],
  ['installer-apps-update', 48, 180_000],
  ['installer-missing-apps-contract', 14],
  ['installer-enrolled-floor-writer', 86, 90_000],
  ['installer-missing-apps-space', 11],
  ['installer-floor-consistency', 7],
  ['installer-floor-census-proof', 3],
  ['installer-floor-pending-prior', 3],
  ['installer-signing-trust', 61],
  ['installer-production-issuer', 15, 420_000, 'production-issuer'],
  ['installer-rollback-backup', 14],
  ['installer-startup', 4],
  ['installer-zvid', 12],
  ['installer-component-artifacts', 13],
  ['installer-fixture-scope', 7],
  ['installer-issuer-qualification', 38],
  ['installer-k1-custody', 34],
  ['installer-profile-decoder', 5],
  ['installer-launcher-handoff', 22],
  ['installer-api-peer', 8],
  ['component-update-worker', 15],
  ['installer-omlx-component', 26],
  ['installer-mlx-component', 22],
  ['installer-runtime-contents', 29],
  ['installer-runtime-assembly', 20],
  ['installer-runtime-package', 24],
  ['installer-runtime-fresh-placement', 57, 300_000],
  ['installer-runtime-reuse', 15],
  ['installer-leftover-runtime', 7],
  ['installer-apps-runtime', 33],
  ['installer-runtime-consumer-fixtures', 15],
  ['self-fix-source', 6],
  ['installer-component-rehearsal', 8],
  ['installer-maintenance', 17],
  ['installer-maintenance-engine', 66],
  ['installer-update-cancel', 19],
  ['installer-legacy-inventory', 11],
  ['installer-legacy-evidence', 8],
  ['installer-enrollment', 21],
  ['installer-enrolled-issuer', 14],
  ['installer-checkpoint-set', 17, 240_000, 'storage'],
  ['installer-maintenance-transport', 18],
  ['installer-maintenance-fixture', 15, 180_000],
  ['installer-lock-custody', 5],
  ['installer-maintenance-fault', 4],
]) {
  if (group !== testGroup) continue;
  test(`${fixture} with disposable data and processes`, (context) => {
    const fixtureEnvironment = ['installer-initial-floor', 'installer-floor-history', 'installer-floor-admission', 'installer-apps-update-admission', 'installer-apps-update', 'installer-official-route-boundary', 'installer-missing-apps-contract', 'installer-enrolled-floor-writer', 'installer-floor-consistency', 'installer-floor-census-proof', 'installer-floor-pending-prior', 'installer-public-chooser', 'installer-plan', 'installer-fresh-coordinator', 'portable-restore-seed', 'installer-runtime-fresh-placement', 'installer-fresh-engine-floor', 'installer-update-engine-floor', 'installer-enrolled-history', 'installer-start-fence',
      'installer-enrolled-delivery', 'installer-update-matched-checkpoint', 'installer-data-folder',
      'root-notes-out-of-build', 'harness-out-of-build', 'docs-out-of-build'].includes(fixture)
      ? { ...env, PATH: `${path.dirname(process.execPath)}:${env.PATH}` }
      : env;
    const selectedCases = suite ? [suite] : !isSourcePackage ? [] : fixture === 'docs-out-of-build' ? packagedDocsCases
      : fixture === 'internal-papers-out-of-build' ? packagedPaperCases : [];
    if (selectedCases === packagedDocsCases) context.diagnostic('Source package: 12 fixture checks; five original Git-tree checks apply in a full checkout.');
    if (selectedCases === packagedPaperCases) context.diagnostic('Source package: 4 fixture checks; two Git-tree checks apply in a full checkout.');
    const testEnvironment = ['personal-access', 'installer-signature-names', 'installer-stage4-apps', 'installer-dependency-members'].includes(fixture)
      ? { ...fixtureEnvironment, ZEROOS_QUALIFICATION_NODE: process.env.ZEROOS_QUALIFICATION_NODE ?? process.execPath } : fixtureEnvironment;
    const python = ['installer-document-reader', 'installer-signature-names'].includes(fixture) ? (process.env.ZEROOS_RELEASE_BUILD_PYTHON ?? '/usr/bin/python3') : '/usr/bin/python3';
    const result = spawnSync(python, ['-I', '-B', '-c', runFixture, `scripts/${fixture}.test.py`, ...selectedCases], {
      cwd: repository, encoding: 'utf8', timeout, env: testEnvironment,
    });
    assert.equal(result.status, 0, String(result.error ?? '') + result.stdout + result.stderr);
    const summary = /\n-{70}\nRan (\d+) tests? in \d+(?:\.\d+)?s\n\nOK\n$/.exec(result.stderr);
    if (exactCounts.has(fixture) || fixture === 'installer-stage4-apps') {
      assert.equal(Number(summary?.[1]), minimum, `expected exactly ${minimum} passing cases: ${result.stderr.slice(-400)}`);
    } else {
      assert.ok(Number(summary?.[1] ?? 0) >= minimum, `expected at least ${minimum} cases: ${result.stderr.slice(-400)}`);
    }
    context.diagnostic(`${summary[1]} Python cases passed`);
    if (fixture === 'installer-checkpoint-expiry') {
      const effect = 'PASS: both obsolete marked snapshot roles and their quarantines are absent, latest and historical pairs are intact, and the next enrolled handoff succeeded.';
      assert.ok(result.stdout.split('\n').includes(effect), 'Required physical checkpoint-retirement effect was not observed');
      context.diagnostic(effect);
    }
    if (fixture === 'installer-production-issuer') {
      const frontiers = [...result.stdout.matchAll(/^PASS: production Apply frontier (\S+) replayed twice; (\S+)\.$/gm)];
      assert.equal(new Set(frontiers.map(([, name]) => name)).size, 22, result.stdout);
      for (const [state, count] of Object.entries({aborted: 6, 'rolled-back': 13, 'committed-offline': 3})) {
        assert.equal(frontiers.filter(([, , outcome]) => outcome === state).length, count, result.stdout);
      }
      for (const [line] of frontiers) context.diagnostic(line);
    }
  });
}

if (routine) {
  const seed = process.env.ZEROOS_OWNED_PYTHON_SEED;
  // 205 X17: the seedless synthetic allocation runs on every routine run. Signing qualification
  // (ZEROOS_SIGNING_QUALIFICATION=1) requires the pinned seed: there a missing seed fails, never skips.
  const signingQualification = process.env.ZEROOS_SIGNING_QUALIFICATION === '1';
  test('owned Python supplier signature allocation on a synthetic library', () => {
    const result = spawnSync('/usr/bin/python3', ['-I', '-B', '-c', runFixture,
      'scripts/installer-owned-allocation.test.py', 'SyntheticAllocation'], {
      cwd: repository, env, encoding: 'utf8', timeout: 120_000,
    });
    assert.equal(result.status, 0, String(result.error ?? '') + result.stderr);
    assert.match(result.stderr, /\nRan 2 tests in [\d.]+s\n\nOK\n$/);
  });
  test('owned Python supplier signature allocation', {skip: seed || signingQualification ? false : 'Pinned relocated CPython seed was not provisioned.'}, () => {
    assert.ok(seed, 'Signing qualification requires ZEROOS_OWNED_PYTHON_SEED, the pinned relocated CPython seed.');
    const result = spawnSync('/usr/bin/python3', ['-I', '-B', '-c', runFixture,
      'scripts/installer-owned-allocation.test.py', 'Allocation'], {
      cwd: repository, env: {...env, ZEROOS_OWNED_PYTHON_SEED: seed}, encoding: 'utf8', timeout: 60_000,
    });
    assert.equal(result.status, 0, String(result.error ?? '') + result.stderr);
    assert.match(result.stderr, /\nRan 4 tests in [\d.]+s\n\nOK\n$/);
  });
  const cases = [
    ['test_release_manifest_excludes_startup_hooks', false],
    ['test_controller_startup_uses_only_bundle_paths', true],
  ];
  for (const [name, needsSeed] of cases) {
    const skip = needsSeed && !seed && !signingQualification ? 'Pinned relocated CPython seed was not provisioned.' : false;
    test(`owned Python startup: ${name}`, {skip}, () => {
      if (needsSeed) assert.ok(seed, 'Signing qualification requires ZEROOS_OWNED_PYTHON_SEED, the pinned relocated CPython seed.');
      const result = spawnSync('/usr/bin/python3', ['-I', '-B', '-c', runFixture,
        'scripts/installer-owned-startup.test.py', `OwnedStartup.${name}`], {
        cwd: repository, env: {...env, ZEROOS_OWNED_PYTHON_SEED: seed ?? ''}, encoding: 'utf8', timeout: 60_000,
      });
      assert.equal(result.status, 0, String(result.error ?? '') + result.stderr);
      assert.match(result.stderr, /\nRan 1 test in [\d.]+s\n\nOK\n$/);
    });
  }
}

if (routine) {
  const stagedNode = path.join(repository, 'runtime/node/bin/node');
  const defaultNode = fs.existsSync(stagedNode) ? stagedNode : process.execPath;
  const sources = [
    ['single', process.env.ZEROOS_QUALIFICATION_NODE ?? defaultNode, 'HX7739G8FX'],
    ['app', process.env.ZEROOS_QUALIFICATION_SIGNED_APP, '2DC432GLL2'],
  ];
  for (const [kind, fixture, team] of sources) {
    const skip = kind === 'app' && fixture === undefined ? 'Pinned Developer ID app was not provisioned.' : false;
    test(`owned Python accepts the pinned Developer ID ${kind} fixture`, {skip}, context => {
      const result = spawnSync('/usr/bin/python3', ['-I','-B','scripts/installer-owned-signature-controls.test.py',
        '--pinned', '--'+kind, fixture, '--'+kind+'-team', team], {cwd:repository,env,encoding:'utf8',timeout:90_000});
      assert.equal(result.status, 0, String(result.error ?? '')+result.stderr+result.stdout);
      const label = kind === 'app' ? 'bundle' : 'single';
      for (const outcome of ['correct team','wrong team','ad-hoc','unsigned']) {
        assert.ok(result.stdout.includes(label+' '+outcome+' PASS'));
      }
      context.diagnostic(result.stdout.trim());
    });
  }
}

if (routine) test('actual staged API keeps the same listener closed until verified open', (context) => {
  const source = path.join(root, 'api-source');
  stageMaintenanceApiFixture(repository, source);
  const result = spawnSync(process.execPath,
    ['--import', 'tsx', '--test', '--test-reporter=spec', 'server/maintenanceApiStartup.test.ts'],
    { cwd: source, encoding: 'utf8', timeout: 120_000, env });
  assert.equal(result.status, 0, String(result.error ?? '') + result.stdout + result.stderr);
  for (const name of ['open', 'not-authorized', 'bad-stamp', 'markers', 'api-home']) {
    assert.ok(result.stdout.includes(`✔ Actual API staged startup ${name}`), result.stdout + result.stderr);
  }
  assert.match(result.stdout, /ℹ pass 5\s/m);
  for (const line of result.stdout.trim().split('\n')) context.diagnostic(line);
});

if (testGroup === 'installed-api') test('installed API bounds the wait for checked publication and preserves the closed listener', { timeout: 75_000 }, (context) => {
  const result = spawnSync(process.execPath,
    ['--test', '--test-reporter=spec', 'scripts/maintenance-api-installed-entry.test.mjs'],
    { cwd: repository, encoding: 'utf8', timeout: 70_000, env: { ...env, ...(process.env.ZEROOS_QUALIFICATION_PYTHON && {
      ZEROOS_QUALIFICATION_PYTHON: process.env.ZEROOS_QUALIFICATION_PYTHON,
    }) } });
  assert.equal(result.status, 0, String(result.error ?? '') + result.stdout + result.stderr);
  assert.ok(result.stdout.includes('✔ installed API prepares with owned CPython 3.12.14 and retires'), result.stdout);
  assert.match(result.stdout, /ℹ pass 7\s/m);
  for (const line of result.stdout.trim().split('\n')) context.diagnostic(line);
});

function launcherQualification(context, mode, timeout, script = 'installer-maintenance-launcher.test.py') {
  const projectionRoot = fs.mkdtempSync('/private/tmp/zeroos-launcher-projection-');
  context.after(() => fs.rmSync(projectionRoot, { recursive: true }));
  const source = path.join(projectionRoot, 'api-source');
  stageMaintenanceApiFixture(repository, source);
  let node = process.env.ZEROOS_QUALIFICATION_NODE ?? path.join(repository, 'runtime/node/bin/node');
  assert.ok(fs.existsSync(node), 'Supply the existing release-pinned Node in ZEROOS_QUALIFICATION_NODE.');
  if (mode === '--qualify-native-issuer') {
    // J5 copies Python beside Node. The other issuer controls still need their legacy framework.
    const python = process.env.ZEROOS_QUALIFICATION_PYTHON ?? path.resolve(node, '../../../python');
    const staged = path.join(projectionRoot, 'j5');
    const prepared = spawnSync('/usr/bin/python3', ['-I', '-B', '-c', [
      'import json, shutil, sys; sys.path.insert(0, "scripts")',
      'from pathlib import Path',
      'from installer_issuer_runtime import real_directory',
      'from installer_owned_projection import PRE_SIGN_PIN',
      'from rollback_kit import RUNTIME, inventory, inventory_digest',
      'from owned_runtime import resolve_owned_node',
      'node, source, root = map(Path, sys.argv[1:])',
      'if not source.is_absolute() or not (source / "bin/zeroos-python").is_file(): raise ValueError("Missing owned Python for J5")',
      'target = root / RUNTIME["executable"]',
      'root.mkdir(mode=0o700)',
      'target.parent.mkdir(parents=True)',
      'manifest = root / "runtime-manifest.json"',
      'shutil.copyfile(node.parents[3] / manifest.name, manifest)',
      'shutil.copy(node, target)',
      'if json.loads(manifest.read_bytes()) != RUNTIME or resolve_owned_node(root) != str(target): raise ValueError("Invalid fixture Node")',
      'destination = root / "runtime/python"',
      'shutil.copytree(real_directory(source), destination, symlinks=True)',
      'if inventory_digest(inventory(destination)) != PRE_SIGN_PIN: raise ValueError("Invalid owned Python for J5")',
    ].join('\n'), node, python, staged], {cwd: repository, env, encoding: 'utf8', timeout: 30_000});
    assert.equal(prepared.status, 0, String(prepared.error ?? '') + prepared.stderr);
    node = path.join(staged, 'runtime/node/bin/node');
  }
  const result = spawnSync('/usr/bin/python3', [
    '-I', '-B', 'scripts/' + script,
    mode, path.join(repository, 'scripts'), source, node,
  ], { cwd: repository, encoding: 'utf8', timeout, env });
  assert.equal(result.status, 0, String(result.error ?? '') + result.stdout + result.stderr);
  for (const line of result.stdout.trim().split('\n')) context.diagnostic(line);
  return result.stdout;
}

if (native) test('disposable launcher integrates writer retirement, signed custody and staged API recovery', (context) => {
  const stdout = launcherQualification(context, '--qualify-disposable-launcher', 180_000);
  for (const receipt of [
    'the release-owned Node matched its manifest',
    'prior API and writer retired',
    'the native controller proved original lock custody',
    'broken signed candidate retired',
    'installer SIGKILL before Open',
    'signed launcher death after the durable stamp',
    'simulated trust and VPN changes',
    'prepared candidate death after Challenge was refused before stamp',
  ]) {
    assert.ok(stdout.includes(`PASS: ${receipt}`), stdout);
  }
});

// The real issuer applies its own offline Seatbelt profile. Use the existing native phase.
if (testGroup === 'packaged-update') test('connected release completes eight stages and publishes its matching receipt', { timeout: 30 * 60_000 }, (context) => {
  const node = process.env.ZEROOS_QUALIFICATION_NODE ?? path.join(repository, 'runtime/node/bin/node');
  const supplier = process.env.ZEROOS_CONNECTED_FIXTURE_RUNTIME ?? path.resolve(node, '../../../..');
  const result = spawnSync('/usr/bin/python3', ['-I', '-B', 'scripts/installer-release-connected.test.py', '-v'], {
    cwd: repository, encoding: 'utf8', timeout: 30 * 60_000 - 1000,
    env: { ...env, ZEROOS_CONNECTED_FIXTURE_RUNTIME: supplier },
  });
  assert.equal(result.status, 0, String(result.error ?? '') + result.stderr + result.stdout);
  assert.match(result.stderr, /Ran 2 tests in [\d.]+s\n\nOK\n$/);
  context.diagnostic('Exactly two cases passed: the outer archive and icon tool fence, and the connected release with eight completions and three published files.');
});

if (testGroup === 'packaged-update') test('signed installed-layout publication commits and rolls back real app bundles', { timeout: 240_000 }, (context) => {
  const stdout = launcherQualification(context, '--qualify-packaged-layout', 230_000);
  assert.match(stdout, /^PASS: packaged app publication confirmed all three gates opened after commit\./m);
  assert.match(stdout, /^PASS: packaged rollback restored the verified previous signed app pair and health\./m);
  assert.equal([...stdout.matchAll(/^PASS: installer dispatch invoked the manifest-pinned signed entry and verified the recorded outcome\./gm)].length, 2);
});

if (testGroup === 'packaged-update') test('J5 disposable exercise uses the real sandboxed APIs and native controller', { timeout: 1_110_000 }, (context) => {
  // Includes four complete native staging and retirement cycles.
  const stdout = launcherQualification(context, '--qualify-native-issuer', 1_100_000, 'installer-native-issuer.test.py');
  for (const label of ['update', 'rollback', 'recovery', 'unexpected-startup']) {
    assert.ok(stdout.includes('PASS: confined J5 ' + label + ' and process retirement.'), stdout);
  }
  assert.match(stdout, /^PASS: closed native listeners survived a publication delay longer than the prior deadline\./m);
  assert.match(stdout, /^PASS: J5 reboot challenge refused same boot and read the same key in a fresh simulated boot process\./m);
  assert.match(stdout, /^PASS: guarded J5 cleanup removed all four case folders and the synthetic key\./m);
});

if (native) test('signed installed-layout cutover replays all 22 durable boundaries', { timeout: 920_000 }, (context) => {
  const stdout = launcherQualification(context, '--qualify-packaged-journal-matrix', 900_000);
  const cases = [...stdout.matchAll(/^PASS: signed durable journal boundary (\S+) replayed twice; (\S+)\.$/gm)];
  assert.equal(new Set(cases.map((entry) => entry[1])).size, 22, stdout);
  assert.equal(cases.filter((entry) => entry[2] === 'committed').length, 3, stdout);
  assert.equal(cases.filter((entry) => entry[2] === 'rolled-back').length, 13, stdout);
  assert.equal(cases.filter((entry) => entry[2] === 'aborted').length, 6, stdout);
});

if (testGroup === 'packaged-update') test('portable issuer bundle never loads host Python', { timeout: 75_000 }, (context) => {
  const node = process.env.ZEROOS_QUALIFICATION_NODE ?? path.join(repository, 'runtime/node/bin/node');
  const release = path.resolve(node, '../../../..');
  assert.ok(fs.existsSync(node), 'Supply the existing release-pinned Node in ZEROOS_QUALIFICATION_NODE.');
  const result = spawnSync('/usr/bin/python3', [
    '-I', '-B', '-c',
    'import runpy, sys; sys.path.insert(0, "scripts"); sys.argv.pop(0); runpy.run_path(sys.argv[0], run_name="__main__")',
    'scripts/installer-portable-issuer.test.py', '--release', release, '--owner-qualification',
  ], { cwd: repository, encoding: 'utf8', timeout: 70_000, env: { ...env, ...(process.env.ZEROOS_QUALIFICATION_PYTHON && {
      ZEROOS_QUALIFICATION_PYTHON: process.env.ZEROOS_QUALIFICATION_PYTHON,
    }) } });
  assert.equal(result.status, 0, String(result.error ?? '') + result.stdout + result.stderr);
  assert.equal([...result.stdout.matchAll(/^PASS:/gm)].length, 6, result.stdout);
  for (const line of result.stdout.trim().split('\n')) context.diagnostic(line);
});

if (testGroup === 'packaged-update') test('fresh Finder bootstrap refuses unsigned delivery and update authority', { timeout: 90_000 }, (context) => {
  const node = process.env.ZEROOS_QUALIFICATION_NODE ?? path.join(repository, 'runtime/node/bin/node');
  const release = path.resolve(node, '../../../..');
  assert.ok(fs.existsSync(node), 'Supply the existing release-pinned Node in ZEROOS_QUALIFICATION_NODE.');
  const result = spawnSync('/usr/bin/python3', ['-I', '-B', '-c',
    'import runpy, sys; sys.path.insert(0, "scripts"); sys.argv.pop(0); runpy.run_path(sys.argv[0], run_name="__main__")',
    'scripts/installer-fresh-native.test.py', '--release', release,
  ], { cwd: repository, encoding: 'utf8', timeout: 85_000, env });
  assert.equal(result.status, 0, String(result.error ?? '') + result.stdout + result.stderr);
  assert.equal([...result.stdout.matchAll(/^PASS:/gm)].length, 3, result.stdout);
  for (const line of result.stdout.trim().split('\n')) context.diagnostic(line);
});

if (testGroup === 'packaged-update') test('sealed provisioning profile verifies an offline synthetic corpus', { timeout: 90_000 }, (context) => {
  const node = process.env.ZEROOS_QUALIFICATION_NODE ?? path.join(repository, 'runtime/node/bin/node');
  const release = path.resolve(node, '../../../..');
  assert.ok(fs.existsSync(node), 'Supply the existing release-pinned Node in ZEROOS_QUALIFICATION_NODE.');
  const result = spawnSync('/usr/bin/python3', ['-I', '-B', '-c',
    'import runpy, sys; sys.path.insert(0, "scripts"); sys.argv.pop(0); runpy.run_path(sys.argv[0], run_name="__main__")',
    'scripts/installer-profile-decoder.test.py', '--native-release', release,
  ], { cwd: repository, encoding: 'utf8', timeout: 85_000, env });
  assert.equal(result.status, 0, String(result.error ?? '') + result.stdout + result.stderr);
  assert.equal([...result.stdout.matchAll(/^PASS:/gm)].length, 3, result.stdout);
  for (const line of result.stdout.trim().split('\n')) context.diagnostic(line);
});

if (testGroup === 'packaged-update') test('restored prior API serves qualified local HTTP under a read-only sandbox', { timeout: 45_000 }, (context) => {
  const projection = fs.mkdtempSync('/private/tmp/zeroos-launcher-projection-');
  context.after(() => fs.rmSync(projection, { recursive: true }));
  const source = path.join(projection, 'api-source');
  stageMaintenanceApiFixture(repository, source);
  const node = process.env.ZEROOS_QUALIFICATION_NODE ?? path.join(repository, 'runtime/node/bin/node');
  assert.ok(fs.existsSync(node), 'Supply the existing release-pinned Node in ZEROOS_QUALIFICATION_NODE.');
  const result = spawnSync('/usr/bin/python3', [
    '-I', '-B', 'scripts/installer-previous-api.test.py', source, node,
  ], { cwd: repository, encoding: 'utf8', timeout: 42_000, env });
  assert.equal(result.status, 0, String(result.error ?? '') + result.stdout + result.stderr);
  assert.match(result.stderr, /Ran 3 tests in [\d.]+s\n\nOK/);
  for (const line of result.stderr.trim().split('\n')) context.diagnostic(line);
});

for (const [name, fixture, args, receipts] of [
  ['signed launchd gate and installer death', 'installer-maintenance-launchd', ['--qualify-disposable-launchd'],
    [/^PASS: exact signed launchd peer,/m, /^PASS: independent tether proved launchd label and group retirement/m]],
  ['signed launchd lock transfer and loss recovery', 'installer-lock-custody-launchd',
    ['--qualify-disposable-lock-custody', path.join(repository, 'scripts')],
    [/^PASS: exact signed launchd successor retained four flock descriptions/m, /^PASS: real installer process loss retired/m,
      /^PASS: failed local adoption sent no retained ACK/m]],
  ['private starting manifest after APFS remount', 'installer-starting-copy-storage', ['--qualify-disposable-starting-copy'],
    [/^PASS: the same private kept manifest survived interrupted publication and an APFS device-number change[.]/m]],
  ['stable installer APFS object identities', 'installer-volume-identity', ['--qualify-disposable-identities'],
    [/^PASS: the public installer API recognizes the system Data mount[.]/m,
      /^PASS: APFS object identities survived a real mount-device change[.]/m,
      /^PASS: foreign volumes, replacement files and unsafe slot names were distinguished[.]/m]],
  ['two enrolled updates across APFS remounts', 'installer-enrolled-updates', ['--qualify-enrolled-updates'],
    [/^PASS: two ordinary enrolled updates committed across two APFS remounts[.]/m,
      /^PASS: first receipts retained, invalid history stopped before consent and foreign volume refused[.]/m,
      /^PASS: authenticated rollback admitted the next update and a replaced selected folder refused[.]/m]],
  ['interrupted enrolled updates across APFS remounts', 'installer-enrolled-interruption', ['--qualify-enrolled-interruptions'],
    [/^PASS: enrolled cutover recovery and outcome survived every reviewed APFS interruption[.]/m]],
  ['enrolled checkpoint and publication after APFS remount', 'installer-enrolled-records', ['--qualify-enrolled-records'],
    [/^PASS: enrolled checkpoint and publication recovered after APFS remount[.]/m,
      /^PASS: wrong issuer, enrollment, receipt purpose and changed bytes refused[.]/m]],
  ['integrated cutover recovery after APFS remount', 'installer-integrated-remount', ['--qualify-integrated-remount'],
    [/^PASS: remounted journal recovered both selected stores and six publication moves[.]/m,
      /^PASS: authenticated refusals kept both stores and apps intact[.]/m]],
  ['mapped Fresh v3 receipts after APFS remount', 'installer-mapped-fresh-remount', ['--qualify-disposable-mapped-fresh'],
    [/^PASS: pending and committed mapped Fresh receipts reopened on renumbered APFS, with original selection and slot identities[.]/m,
      /^PASS: the reserved disposable image was detached when its physical device ID was unavailable[.]/m]],
  ['sealed app publication after APFS remount', 'installer-publication-remount', ['--qualify-disposable-publication'],
    [/^PASS: sealed fixture publication recovered across an APFS device-number change[.]/m,
      /^PASS: legacy, wrong-root, wrong-key, altered and replacement identities refused[.]/m,
      /^PASS: pending Fresh v2 receipt recovered after APFS remount and refused a wrong volume or replacement[.]/m,
      /^PASS: a second APFS remount resumed the interrupted Fresh undo, and hard links and symlinks refused[.]/m,
      /^PASS: Fresh app-only remount retained the changed selection and restored the original tracked app IDs[.]/m]],
  ['enrolled APFS restore and rebind after reconnect', 'installer-external-root', ['--qualify-disposable-external'],
    [/^Confirmed rolled_back after device-number change\./m, /^Confirmed completed after device-number change\./m,
      /^The pinned external volume reader refused the ownership-ignored mount\./m]],
  ['complete software archives and physical savings across APFS remounts', 'installer-used-release-payloads', ['--qualify-materialized-archive'],
    [/^PASS: complete oldest, middle and newest software survived 100 archive operations and an APFS remount[.]/m,
      /^PASS: subsequent enrolled update, transaction rollback, next update, and manual lookup retained every record[.]/m,
      /^APFS volume free-byte change: independent=\d+ alreadyShared=-?\d+/m]],
  ['combined enrolled retention through the issuer across an APFS remount', 'installer-retention-handoff', ['--qualify-combined-retention'],
    [/^PASS: the enrolled issuer retired both older app copies and listed runtime bytes under its real held locks[.]/m,
      /^PASS: both matching older snapshot roles and quarantines disappeared after the enrolled issuer handoff[.]/m,
      /^PASS: the newest rollback, historical protected snapshots, private runtime files and prior signed records survived[.]/m,
      /^PASS: on the same history after a changed APFS device number the next update committed, an interruption rolled back, and the following update committed[.]/m,
      /^PASS: an injected housekeeping failure left the update committed and made the independent cleanup check fail[.]/m,
      /^PASS: an unverifiable older software package kept both matching old private snapshots intact[.]/m]],
  ['enrolled update retention across APFS remounts', 'installer-retention', ['--qualify-retention-remount'],
    [/^PASS: obsolete enrolled payloads retired with every signed record unchanged[.]/m,
      /^PASS: after an APFS remount the next update committed, a failed update rolled back, and a replaced release folder or foreign volume retired nothing[.]/m]],
]) {
  const disposableVolume = ['installer-mapped-fresh-remount', 'installer-external-root', 'installer-publication-remount', 'installer-integrated-remount', 'installer-volume-identity',
    'installer-starting-copy-storage', 'installer-enrolled-records', 'installer-enrolled-updates', 'installer-enrolled-interruption', 'installer-retention-handoff', 'installer-retention', 'installer-used-release-payloads'].includes(fixture);
  if (disposableVolume ? !storage : !native) continue;
  test(name, (context) => {
    const result = spawnSync('/usr/bin/python3', ['-B', `scripts/${fixture}.test.py`, ...args], {
      cwd: repository, encoding: 'utf8', timeout: 120_000,
      env: fixture === 'installer-mapped-fresh-remount' ? { ...env, PATH: `${path.dirname(process.execPath)}:${env.PATH}` } : env,
    });
    assert.equal(result.status, 0, String(result.error ?? '') + result.stdout + result.stderr);
    for (const receipt of receipts) assert.match(result.stdout, receipt);
    for (const line of result.stdout.trim().split('\n')) context.diagnostic(line);
  });
}
