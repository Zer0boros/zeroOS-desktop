import fs from 'node:fs';
import path from 'node:path';
import type { RuntimeComponent, RuntimePrerequisite, RuntimeReleaseCheck, RuntimeVersion } from '../shared/contracts/runtimePrerequisites.js';
import { externalOmlxAppPath, externalOmlxVersion as verifiedExternalOmlxVersion } from './omlx/nativeLaunch.js';
import omlxRelease from './omlx/release.json' with {type:'json'};
import { parsePyvenv, runRuntimePreflight, type RuntimePreflightInput } from './runtimePreflight.js';

const MAX_METADATA_BYTES = 256 * 1024;
const MAX_PACKAGES = 2048;
const DIST_INFO = /^(mlx|mlx_lm|mlx_vlm|mflux)-[0-9][0-9A-Za-z.!+_-]{0,63}\.dist-info$/;
const VERSION = /^[0-9][0-9A-Za-z.!+_-]{0,63}$/;

function readMetadata(file: string | URL, maxBytes = MAX_METADATA_BYTES) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.size < 1 || info.size > maxBytes) return '';
    const bytes = Buffer.alloc(info.size);
    if (fs.readSync(fd, bytes) !== info.size) return '';
    return bytes.toString('utf8');
  } finally { fs.closeSync(fd); }
}

function readPrerequisiteMetadata(file: string, limit: number): string | undefined {
  try { return readMetadata(file, limit) || undefined; } catch { return undefined; }
}

function packageDirectory(runtime: string, release: string | undefined, interpreter: string) {
  if (release) {
    // Mapped installers ship a standalone interpreter and package tree under the
    // selected runtime digest. Legacy installations use the venv layout below.
    const descriptor = JSON.parse(readMetadata(path.join(release, 'ai-runtime.json'), 16 * 1024));
    const safeMember = (name: unknown): name is string => typeof name === 'string' &&
      name.split('/').every(part => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(part));
    if (descriptor.format !== 'zeroos-ai-runtime' || descriptor.version !== 1 ||
        !/^[a-f0-9]{64}$/.test(descriptor.installedDigest) || !safeMember(descriptor.interpreter) ||
        !safeMember(descriptor.sitePackages)) throw Error('Invalid runtime package location.');
    const base = path.join(path.dirname(path.dirname(release)), 'runtimes', 'mlx', descriptor.installedDigest);
    if (path.join(base, descriptor.interpreter) !== interpreter) throw Error('Runtime package selection changed.');
    return path.join(base, descriptor.sitePackages);
  }
  if (fs.realpathSync(runtime) !== runtime) throw Error('Runtime location changed.');
  const cfg = parsePyvenv(readMetadata(path.join(runtime, 'pyvenv.cfg'), 4096));
  const python = /^3\.\d{1,2}(?=\.|$)/.exec(cfg.version_info ?? cfg.version ?? '')?.[0];
  if (!python) throw Error('Unknown local runtime layout.');
  return path.join(runtime, 'lib', 'python' + python, 'site-packages');
}

export function supportsInstalledMedia(role: 'vision'|'image', interpreter: string, release?: string) {
  const name = role === 'vision' ? 'mlx-vlm' : 'mflux';
  const version = role === 'vision' ? '0.6.17' : '0.19.1';
  try {
    const packages = packageDirectory(path.dirname(path.dirname(interpreter)),release,interpreter);
    const modules = role === 'vision'
      ? ['mlx_vlm/__init__.py','mlx_vlm/utils.py','mlx_vlm/models/qwen3_vl/qwen3_vl.py',
          'mlx_vlm/models/qwen3_vl/language.py','mlx_vlm/models/qwen3_vl/processing_qwen3_vl.py']
      : ['mflux/__init__.py','mflux/models/common/config/model_config.py',
          'mflux/models/flux2/variants/txt2img/flux2_klein.py','mflux/models/z_image/variants/z_image.py'];
    if (!modules.every(member => {
      const file = path.join(packages,member);
      return fs.realpathSync(file) === file && fs.lstatSync(file).isFile();
    })) return false;
    const folder = path.join(packages,name.replaceAll('-','_')+'-'+version+'.dist-info');
    if (fs.realpathSync(folder) !== folder) return false;
    const metadata = readMetadata(path.join(folder,'METADATA')).split(/\r?\n\r?\n/,1)[0];
    const pkg = /^Name:[ \t]*([^\r\n]+)\r?$/im.exec(metadata)?.[1].trim().toLowerCase().replaceAll('_','-');
    return pkg === name && /^Version:[ \t]*([^\r\n]+)\r?$/im.exec(metadata)?.[1].trim() === version;
  } catch { return false; }
}

function installedVersions(runtime: string, release: string | undefined, interpreter: string): Pick<RuntimePrerequisite, 'versions' | 'mediaLibraries'> {
  try {
    const packages = packageDirectory(runtime, release, interpreter);
    if (fs.realpathSync(packages) !== packages) return {versions: []};
    const versions: Record<string, string | null> = {};
    const entries = fs.opendirSync(packages);
    try {
      let count = 0;
      let entry: fs.Dirent | null;
      while ((entry = entries.readSync()) !== null) {
        if (++count > MAX_PACKAGES) return {versions: []};
        const match = DIST_INFO.exec(entry.name);
        if (!match) continue;
        const name = match[1].replace('_', '-');
        if (!entry.isDirectory() || Object.hasOwn(versions, name)) { versions[name] = null; continue; }
        const directory = path.join(packages, entry.name);
        if (fs.realpathSync(directory) !== directory) { versions[name] = null; continue; }
        const headers = (readPrerequisiteMetadata(path.join(directory, 'METADATA'), MAX_METADATA_BYTES) ?? '').split(/\r?\n\r?\n/, 1)[0];
        const recordName = /^Name:[ \t]*([^\r\n]+)\r?$/im.exec(headers)?.[1].trim().toLowerCase().replace(/_/g, '-');
        const version = /^Version:[ \t]*([^\r\n]+)\r?$/im.exec(headers)?.[1].trim();
        versions[name] = recordName === name && version && VERSION.test(version) ? version : null;
      }
    } finally { entries.closeSync(); }
    const mediaLibraries: RuntimePrerequisite['mediaLibraries'] = {};
    for (const pkg of ['mlx-vlm', 'mflux'] as const) {
      const version = versions[pkg];
      if (version) mediaLibraries[pkg] = version;
    }
    const core = (['mlx', 'mlx-lm'] as const).flatMap(pkg => {
      const version = versions[pkg];
      return version ? [{package:pkg, version}] : [];
    });
    return {versions: core, mediaLibraries};
  } catch { return {versions: []}; }
}

function unavailable(component: RuntimeComponent, state: 'missing' | 'unavailable'): RuntimePrerequisite {
  return {component, state, versions:[], detectedAt:null};
}

/** The setup/Settings read uses the same files as startup without running the installed interpreter. */
export async function inspectMlxPrerequisite(input: Omit<RuntimePreflightInput, 'probe'>, release?: string): Promise<RuntimePrerequisite> {
  try {
    const result = await runRuntimePreflight({...input, probe:false}, {readSmall:readPrerequisiteMetadata});
    if (!result.ok) return unavailable('mlx', result.code === 'MLX_RUNTIME_NOT_PROVISIONED' ? 'missing' : 'unavailable');
    const runtime = path.dirname(path.dirname(input.pythonPath));
    return {component:'mlx', state:'detected', ...installedVersions(runtime, release, input.pythonPath), detectedAt:new Date().toISOString()};
  } catch { return unavailable('mlx', 'unavailable'); }
}

async function inspectOmlxPrerequisite(): Promise<RuntimePrerequisite> {
  try {
    if (process.platform !== 'darwin' || process.arch !== 'arm64') return unavailable('omlx', 'unavailable');
    const app = externalOmlxAppPath();
    if (!app) return unavailable('omlx', 'unavailable');
    if (!fs.lstatSync(app, {throwIfNoEntry:false})) return unavailable('omlx', 'missing');
    // The shared verifier returns a version only after checking the signed bundle and pinned hashes.
    const version = await verifiedExternalOmlxVersion();
    if (!version || !VERSION.test(version)) return unavailable('omlx', 'unavailable');
    return {component:'omlx', state:'verified', versions:[{package:'omlx', version}], detectedAt:new Date().toISOString()};
  } catch { return unavailable('omlx', 'unavailable'); }
}

export async function inspectRuntimePrerequisite(component: RuntimeComponent): Promise<RuntimePrerequisite> {
  if (component === 'omlx') return inspectOmlxPrerequisite();
  try {
    const {mainRuntimeDependencies, mappedReleaseFolder} = await import('./mlxRuntime.js');
    const {qualificationDataRoot} = await import('./qualification.js');
    const [pythonPath, workerPath] = mainRuntimeDependencies();
    return inspectMlxPrerequisite({pythonPath, workerPath, rootAuthority:qualificationDataRoot() ? 'selected' : 'legacy-default'}, mappedReleaseFolder());
  } catch { return unavailable('mlx', 'unavailable'); }
}

/** Compare only the approved versions shipped in this release. Never query a vendor or authorize an installation. */
export async function checkRuntimeRelease(component: RuntimeComponent, observe = inspectRuntimePrerequisite): Promise<RuntimeReleaseCheck> {
  let approvedVersions: RuntimeVersion[] = [];
  try {
    if (component === 'omlx') approvedVersions = [{package:'omlx',version:omlxRelease.version}];
    else {
      const requirements = readMetadata(new URL('./mlx-runtime-requirements.txt', import.meta.url), 4096);
      approvedVersions = (['mlx','mlx-lm'] as const).flatMap(pkg => {
        const exact = requirements.split(/\r?\n/).filter(line => line.startsWith(`${pkg}==`));
        const version = exact.length === 1 && exact[0].slice(pkg.length + 2);
        return version && VERSION.test(version) ? [{package:pkg,version}] : [];
      });
    }
  } catch { /* A missing catalog cannot authorize anything. */ }
  const installed = await observe(component);
  const observed = new Map(installed.versions.map(({package:pkg,version}) => [pkg,version]));
  const comparable = approvedVersions.length === (component === 'mlx' ? 2 : 1)
    && approvedVersions.every(version => observed.has(version.package));
  const comparison = !comparable ? 'unknown'
    : approvedVersions.every(version => observed.get(version.package) === version.version) ? 'matches' : 'differs';
  return {installed,approvedVersions,comparison};
}
