import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { copyCleanCheckSource, inspectDependencySource } from './codingDependencySnapshot.js';

/** Called on Build-owned snapshot directories after the runner confirms the task grant.
 * The launcher/runner owns the pinned Node image, sandbox and process settlement. */
type BuildCheckDirectories = { candidate: string; dependencies: string; runtime: string };
type BuildCheckKind = 'typescript' | 'react-test';
// This table governs only the normal Build runner. Add an exact host only after
// native qualification. Historical receipt recognition is independent of the live host.
const buildTypeScriptProfiles = new Map([
  ['darwin/arm64/27.2.0', 'build-react-node24-ts59-darwin27.2/v1']
]);

function profileForHost(host: { platform: string; arch: string; release: string }) {
  return buildTypeScriptProfiles.get([host.platform, host.arch, host.release].join('/'));
}

export function currentHostSupportsBuildTypeScriptChecks() {
  return !!profileForHost({platform:process.platform, arch:process.arch, release:os.release()});
}

export function buildTypeScriptCheckProfileForHost(host: { platform: string; arch: string; release: string }) {
  const profile = profileForHost(host);
  const key = [host.platform, host.arch, host.release].join('/');
  if (!profile) throw new Error('ZER0 needs native TypeScript checker requalification for ' + key + ' before it can run project checks.');
  return profile;
}

export function isBuildTypeScriptCheckProfile(profile: string) {
  return Array.from(buildTypeScriptProfiles.values()).includes(profile);
}
const packages = [
  {
    name: 'react', version: '19.2.8', digest: '7af1c6251c3cb8392ae53a081a8e0607d789b0e037752c3de94b765f74eaf8c8',
    integrity: 'sha512-PWaYA1L/q9u2u7xYQi+Y3L3Yfnie7XyLeaJICV1MGD6LprsBxcAqGjYyr0eY3p+QdsA+x/Irkt4Qif8D63+Sbw==',
    resolved: 'https://registry.npmjs.org/react/-/react-19.2.8.tgz'
  },
  {
    name: '@types/react', version: '19.2.18', digest: '4d59bf4f821227a47d855f7bb1b7577ee5ebef04af6ae36affa2096c5aa64481',
    integrity: 'sha512-AnzbBERsrLKtk2XSfTbYRLjQPdy116Sty4q+T+Bp3IC4l6jNBvreVPAHmpq9qhXQM7CXZPjLVmGMw9sy+hxQ3w==',
    resolved: 'https://registry.npmjs.org/@types/react/-/react-19.2.18.tgz'
  },
  {
    name: 'csstype', version: '3.2.3', digest: '51a06d475457b8dcbdd1041923e6205cc7613166d25ee4fb338f9d25603abed6',
    integrity: 'sha512-z1HGKcYy2xA8AGQfwrn0PAy+PB7X/GSj3UVJW9qKyn43xWa+gl5nXmU4qqLMRzWVLFC8KusUX8T/0kCiOYpAIQ==',
    resolved: 'https://registry.npmjs.org/csstype/-/csstype-3.2.3.tgz'
  },
] as const;
const compiler = { name: 'typescript', version: '5.9.3', digest: '91cb6b57a28f6a706a26415962ca1428959496202e6c459924b3bfb1bf5ba466' };
const semverSha = 'd89ed53251e85463bf4300ae9a3e258dc75eb73eb2820d524bd05f4451bed3d4';
const ownedModules = fileURLToPath(new URL('../node_modules', import.meta.url));
const testFile = 'test.test.mjs';

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function inputFile(root: string, relative: string) {
  const file = path.join(root, relative);
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || await fs.realpath(file) !== file || stat.size > 1024 * 1024)
    throw new Error('Unsupported Build check input: ' + relative);
  return file;
}

async function readJson(root: string, relative: string): Promise<Record<string, unknown>> {
  const value: unknown = JSON.parse(await fs.readFile(await inputFile(root, relative), 'utf8'));
  if (!object(value)) throw new Error('Unsupported Build check JSON: ' + relative);
  return value;
}

function checkConfig(config: Record<string, unknown>, changedTypeScriptPaths: readonly string[]) {
  const options = config.compilerOptions;
  const expected: Record<string, unknown> = {
    target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noEmit: true,
    types: [], lib: ['ES2022', 'DOM']
  };
  // A closed configuration prevents project-selected writers, plugins, resolution roots or loaders.
  if (Object.keys(config).some(key => key !== 'files' && key !== 'compilerOptions') ||
    !object(options) || Object.keys(options).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([key, value]) => JSON.stringify(options[key]) !== JSON.stringify(value)) ||
    !Array.isArray(config.files) || !config.files.length || config.files.length > 256 ||
    config.files.some(file => typeof file !== 'string' || !file.endsWith('.ts') ||
      !file.split('/').every(part => /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(part) && part.toLowerCase() !== 'node_modules')))
    throw new Error('Unsupported Build TypeScript configuration');
  const inputs = new Set(config.files);
  if (changedTypeScriptPaths.some(file => !inputs.has(file)))
    throw new Error('A changed TypeScript file is outside the compiler inputs in tsconfig.json.');
}

async function inspectPinnedPackage(modules: string, pin: {name: string; version: string; digest: string}, signal?: AbortSignal) {
  const root = path.join(modules, pin.name);
  const identity = await inspectDependencySource(root, [root], { signal });
  if (identity.digest !== pin.digest) throw new Error('Build tool package identity changed: ' + pin.name);
  const manifest = await readJson(root, 'package.json');
  if (manifest.name !== pin.name || manifest.version !== pin.version)
    throw new Error('Build tool package version changed: ' + pin.name);
  return { name: pin.name, root, manifest, identity, location: 'node_modules/' + pin.name };
}

export async function stageBuildTypeScriptCheck(kind: BuildCheckKind, parts: BuildCheckDirectories,
  signal?: AbortSignal, checkpoint?: () => void | Promise<void>, changedTypeScriptPaths: readonly string[] = []): Promise<{ argv: string[]; profileId: string }> {
  const check = async () => { signal?.throwIfAborted(); await checkpoint?.(); signal?.throwIfAborted(); };
  await check();
  const profileId = buildTypeScriptCheckProfileForHost({ platform: process.platform, arch: process.arch, release: os.release() });
  if (kind !== 'typescript' && kind !== 'react-test') throw new Error('Unsupported Build check recipe');
  const { candidate, dependencies, runtime } = parts;
  const job = path.dirname(candidate);
  for (const [directory, name] of [[candidate, 'candidate'], [dependencies, 'node_modules'], [runtime, 'runtime']]) {
    const stat = await fs.lstat(directory);
    if (directory !== path.join(job, name) || await fs.realpath(directory) !== directory ||
      !stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
      throw new Error('Build check requires owned private job directories');
  }
  if ((await fs.readdir(dependencies)).length) throw new Error('Build check requires an empty private dependency directory');

  const manifest = await readJson(candidate, 'package.json');
  const lock = await readJson(candidate, 'package-lock.json');
  const config = await readJson(candidate, 'tsconfig.json');
  checkConfig(config, changedTypeScriptPaths);
  await inputFile(candidate, testFile);
  const supportedLocations = new Set(['', ...packages.map(p => 'node_modules/' + p.name)]);
  if (!object(lock.packages) || Object.keys(lock.packages).length !== supportedLocations.size ||
    Object.keys(lock.packages).some(location => !supportedLocations.has(location)))
    throw new Error('Unsupported Build React dependency lock');
  for (const pin of packages) {
    const entry = lock.packages['node_modules/' + pin.name];
    if (!object(entry) || entry.version !== pin.version ||
      (entry.integrity !== undefined && entry.integrity !== pin.integrity) ||
      (entry.resolved !== undefined && entry.resolved !== pin.resolved && entry.integrity !== pin.integrity))
      throw new Error('Unsupported Build React lock artifact: ' + pin.name);
  }
  if (manifest.imports || manifest.exports || manifest.workspaces || manifest.optionalDependencies || manifest.peerDependencies)
    throw new Error('Unsupported Build React project manifest');

  const candidateInventory = await inspectDependencySource(candidate, [candidate], { signal });
  if (candidateInventory.files.some(entry => entry.relative.split('/').some(part => part.toLowerCase() === 'node_modules') ||
    entry.relative.toLowerCase().endsWith('/package.json'))) throw new Error('Unsupported nested project dependency inputs');
  await check();
  const modules = await fs.realpath(ownedModules);
  const pinnedCompiler = await inspectPinnedPackage(modules, compiler, signal);
  const projectPackages = [];
  for (const pin of packages) projectPackages.push(await inspectPinnedPackage(modules, pin, signal));

  const require = createRequire(import.meta.url);
  const semver = path.join(modules, 'semver', 'semver.js');
  if (await fs.realpath(require.resolve('typescript')) !== path.join(pinnedCompiler.root, 'lib/typescript.js') ||
    await fs.realpath(require.resolve('semver')) !== semver ||
    createHash('sha256').update(await fs.readFile(semver)).digest('hex') !== semverSha)
    throw new Error('Build configuration parser identity changed');
  const { validateLockedGraph, parseApprovedConfig } = await import('./codingProjectCompatibility.js');
  validateLockedGraph(manifest, lock, projectPackages, { os: process.platform, arch: process.arch });
  await check();

  for (const pkg of projectPackages) {
    const destination = path.join(dependencies, pkg.name);
    await fs.mkdir(path.dirname(destination), { mode: 0o700, recursive: true });
    await copyCleanCheckSource(pkg.root, destination, pkg.identity, signal);
    const staged = await inspectDependencySource(destination, [destination], { signal });
    if (staged.digest !== pkg.identity.digest) throw new Error('Staged Build dependency identity changed: ' + pkg.name);
    await check();
  }

  let compilerRoot = pinnedCompiler.root;
  let compilerInventory = pinnedCompiler.identity;
  if (kind === 'typescript') {
    compilerRoot = path.join(runtime, 'typescript');
    await copyCleanCheckSource(pinnedCompiler.root, compilerRoot, pinnedCompiler.identity, signal);
    compilerInventory = await inspectDependencySource(compilerRoot, [compilerRoot], { signal });
    if (compilerInventory.digest !== compiler.digest) throw new Error('Staged Build compiler identity changed');
  }
  const dependencyInventory = await inspectDependencySource(dependencies, [dependencies], { signal });
  parseApprovedConfig(candidate, dependencies, compilerRoot, 'tsconfig.json', candidateInventory, dependencyInventory, compilerInventory);
  await check();
  const argv = kind === 'typescript'
    ? [path.join(compilerRoot, 'lib/tsc.js'), '--noEmit', '--incremental', 'false', '--project', path.join(candidate, 'tsconfig.json')]
    : ['--test', '--test-concurrency=1', path.join(candidate, testFile)];
  return { argv, profileId };
}
