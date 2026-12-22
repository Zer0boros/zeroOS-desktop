import { RELEASE_NODE_SHA256 } from './releaseNodeDigest.ts';
/** Git-independent immutable CHECK inputs. Only trusted profile registry paths
 * enter this adapter. Mechanical npm/config logic remains shared with Git checks. */
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { isDeepStrictEqual as equal } from 'node:util';
import { callerHash, callerId, callerRequire as must, type CallerRef } from './callerContracts.js';
import { callerAuthorityAllows, type CallerProfile, type FrozenCallerAuthority, type CallerGrant } from './callerAuthorityForms.js';
import { rootIdentity } from './lifecycleStoreIO.js';
import { workspaceRelative } from './codingWorkspaceForms.js';
import { inspectDependencySource, copyApprovedDependencies, copyCleanCheckSource, verifyDependencyApprovals, type DependencyApproval } from './codingDependencySnapshot.ts';
import { validateLockedGraph, parseApprovedConfig, COMPATIBILITY_TOOLS } from './codingProjectCompatibility.ts';
import { sealCodingCheckJob, codingCheckEnvironment, codingCheckProfile, fileHash, type SealedCheckJob, type CheckJob, type CheckLimits } from './codingCheckRunner.ts';
import { TSX_CHECK_PROFILE, TSX_EXECUTION, verifyTsxPackages, ESBUILD_SHA256 } from './codingTsxProfile.ts';
import { parseWorkspaceCheckSnapshot, snapshotDigest, type WorkspaceCheckSnapshot, type Image } from './codingDjobForms.js';
const require = createRequire(import.meta.url), ts = require('typescript') as typeof import('typescript');
export const CHECK_SNAPSHOT_LIMITS = Object.freeze({
    entries: 4096, manifestBytes: 524288, pieceBytes: 262144, preparedBytes: 1073741824
});
export const CHECK_EXCLUSIONS = ['.git', 'node_modules', 'dist', 'build', 'out', 'coverage', '.cache', '.next', '.turbo', '.zeroos'];
export type CheckKind = 'typecheck' | 'tests';
export type WorkspaceCheckTools = {
    node: Image;
    compiler: DependencyApproval;
    gate: Image;
    helper: Image;
    observer: Image;
    installation: {
        root: string;
        approvalRefs: CallerRef[];
        sources: DependencyApproval[];
        packages: Array<{
            name: string;
            root: string;
            location?: string;
        }>;
    };
    workParent: string;
};
export type CheckProfileDescriptor = {
    id: string;
    revision: 1;
    checkKind: CheckKind;
    nodeSha: string;
    compilerSha: string;
    images: Record<string, string>;
    installationSha: string;
    selection: 'authorized-source/v1';
    config: 'tsconfig.json';
    lock: 'npm-lock-v3';
    limits: typeof CHECK_SNAPSHOT_LIMITS;
    platform: {
        os: string;
        arch: string;
        release: string;
    };
    recipe: 'private-inputs-scratch-output-no-network/v1';
};
const here = path.dirname(fileURLToPath(import.meta.url));
// Include the watchdog's portable creation dependency reached through lifecycleStoreIO.
const sourceImages = ['releaseNodeDigest.ts', 'codingDjobWatchdog.ts', 'codingDjobPipe.ts', 'codingCheckWatchdog.ts', 'codingCheckRunner.ts', 'codingTsxProfile.ts', 'codingWorkspaceCheckSnapshot.ts', 'codingProjectCompatibility.ts', 'codingDependencySnapshot.ts', 'lifecycleStoreIO.ts', 'portableCreation.ts'];
export async function resolveWorkspaceCheckProfile(tools: WorkspaceCheckTools, kind: CheckKind): Promise<CheckProfileDescriptor> {
    must(['typecheck', 'tests'].includes(kind), 'PROFILE');
    must(process.platform === 'darwin' && os.arch() === 'arm64' && os.release() === '27.0.0', 'PLATFORM');
    must(tools.node.sha256 === RELEASE_NODE_SHA256 && tools.compiler.identity.digest === '91cb6b57a28f6a706a26415962ca1428959496202e6c459924b3bfb1bf5ba466', 'TOOLCHAIN');
    const images: Record<string, string> = {};
    for (const name of sourceImages)
        images[name] = await fileHash(path.join(here, name));
    for (const [name, image] of Object.entries({
        node: tools.node, gate: tools.gate, helper: tools.helper, observer: tools.observer
    })) {
        must(await fs.realpath(image.path) === image.path && (await fs.lstat(image.path)).isFile() && (await fs.lstat(image.path)).nlink === 1 && await fileHash(image.path) === image.sha256, 'IMAGE');
        images[name] = image.sha256;
    }
    must(await fileHash(COMPATIBILITY_TOOLS.typescript) === await fileHash(path.join(tools.compiler.root, 'lib/typescript.js')) && await fileHash(COMPATIBILITY_TOOLS.semver) === 'd89ed53251e85463bf4300ae9a3e258dc75eb73eb2820d524bd05f4451bed3d4', 'PARSER');
    return {
        id: kind === 'typecheck' ? 'offline-node24-ts59/v1' : TSX_CHECK_PROFILE, revision: 1, checkKind: kind, nodeSha: tools.node.sha256, compilerSha: tools.compiler.identity.digest, images, installationSha: callerHash({
            identity: await rootIdentity(tools.installation.root), sources: tools.installation.sources, packages: tools.installation.packages
        }), selection: 'authorized-source/v1', config: 'tsconfig.json', lock: 'npm-lock-v3', limits: CHECK_SNAPSHOT_LIMITS, platform: {
            os: process.platform, arch: os.arch(), release: os.release()
        }, recipe: 'private-inputs-scratch-output-no-network/v1'
    };
}
export type SourceEntry = {
    relative: string;
    dev: number;
    ino: number;
    size: number;
    mode: number;
    mtime: number;
    ctime: number;
    sha256: string;
};
const stamp = (s: import('node:fs').Stats) => ({
    dev: s.dev, ino: s.ino, size: s.size, mode: s.mode & 0o777, mtime: s.mtimeMs, ctime: s.ctimeMs
});
async function noFollowFile(root: string, relative: string) {
    workspaceRelative(relative);
    let at = root;
    for (const part of relative.split('/')) {
        at = path.join(at, part);
        const st = await fs.lstat(at);
        must(!st.isSymbolicLink() && await fs.realpath(at) === at, 'SOURCE_LINK');
    }
    const st = await fs.lstat(at);
    must(st.isFile() && st.nlink === 1 && !(st.mode & 0o7000) && st.size <= 67108864, 'SOURCE_FILE');
    return {
        file: at, st
    };
}
export async function sourceInventory(root: string, scopes: Array<{
    kind: 'file' | 'subtree';
    path: string;
}>, signal?: AbortSignal, authorize?: (relative: string) => void) {
    const entries: SourceEntry[] = [];
    const seen = new Set<string>();
    let bytes = 0;
    async function visit(relative: string) {
        signal?.throwIfAborted();
        if (relative.split('/').some(p => CHECK_EXCLUSIONS.includes(p)))
            return;
        workspaceRelative(relative);
        let at = root;
        for (const part of relative.split('/')) {
            at = path.join(at, part);
            const s = await fs.lstat(at);
            must(!s.isSymbolicLink() && await fs.realpath(at) === at, 'SOURCE_LINK');
        }
        const st = await fs.lstat(at);
        if (st.isDirectory()) {
            const before = stamp(st);
            for (const n of (await fs.readdir(at)).sort())
                await visit(relative + '/' + n);
            must(equal(before, stamp(await fs.lstat(at))), 'SOURCE_CHANGED');
            return;
        }
        if (seen.has(relative))
            return;
        const source = await noFollowFile(root, relative);
        authorize?.(relative);
        const sha256 = await fileHash(source.file);
        must(equal(stamp(source.st), stamp(await fs.lstat(source.file))), 'SOURCE_CHANGED');
        entries.push({
            relative, ...stamp(source.st), sha256
        });
        seen.add(relative);
        bytes += source.st.size;
        must(entries.length <= CHECK_SNAPSHOT_LIMITS.entries && bytes <= CHECK_SNAPSHOT_LIMITS.preparedBytes, 'SNAPSHOT_CAPACITY');
    }
    for (const s of scopes) {
        workspaceRelative(s.path);
        const st = await fs.lstat(path.join(root, s.path));
        must(s.kind === 'file' ? st.isFile() : st.isDirectory(), 'SCOPE_KIND');
        await visit(s.path);
    }
    entries.sort((a, b) => a.relative.localeCompare(b.relative));
    must(entries.length > 0 && Buffer.byteLength(JSON.stringify(entries)) <= CHECK_SNAPSHOT_LIMITS.manifestBytes, 'MANIFEST_CAPACITY');
    return entries;
}
export async function snapshotFreshness(snapshot: WorkspaceCheckSnapshot, manifest: SourceEntry[], scopes: Array<{
    kind: 'file' | 'subtree';
    path: string;
}>): Promise<'current' | 'stale' | 'unverified'> {
    try {
        const { id, ...identity } = snapshot.workspace;
        void id;
        if (!equal(await rootIdentity(identity.path), identity))
            return 'stale';
        const actual = await sourceInventory(identity.path, scopes);
        return equal(actual, manifest) ? 'current' : 'stale';
    }
    catch {
        return 'unverified';
    }
}
async function readonly(dir: string) {
    for (const n of await fs.readdir(dir)) {
        const f = path.join(dir, n), st = await fs.lstat(f);
        must(!st.isSymbolicLink(), 'PRIVATE_LINK');
        if (st.isDirectory())
            await readonly(f);
        else
            await fs.chmod(f, st.mode & 0o111 ? 0o755 : 0o444);
    }
    await fs.chmod(dir, 0o555);
}
export type PreparedWorkspaceCheck = {
    snapshot: WorkspaceCheckSnapshot;
    manifest: SourceEntry[];
    manifestPieces: string[];
    profile: CallerProfile;
    descriptor: CheckProfileDescriptor;
    job: SealedCheckJob;
    bundle: string;
    scopes: Array<{
        id: string;
        kind: 'file' | 'subtree';
        path: string;
    }>;
    sourceSha: string;
    inputBytes: number;
};
export type WorkspaceCheckReservation = Omit<PreparedWorkspaceCheck, 'job'> & {
    job: CheckJob;
};
export async function prepareWorkspaceCheck(input: {
    tools: WorkspaceCheckTools;
    kind: CheckKind;
    workspaceId: string;
    frozen: FrozenCallerAuthority;
    current: {
        schemaVersion: number;
        revision: number;
        callerGrants?: CallerGrant[];
    };
    origin: WorkspaceCheckSnapshot['origin'];
    signal?: AbortSignal;
    limits?: Partial<CheckLimits>;
    storeManifest: (piece: string) => Promise<CallerRef>;
    reserve: (reservation: WorkspaceCheckReservation) => Promise<void>;
}): Promise<PreparedWorkspaceCheck> {
    const { tools, frozen, current, origin, signal } = input;
    signal?.throwIfAborted();
    const descriptor = await resolveWorkspaceCheckProfile(tools, input.kind), descriptorSha = callerHash(descriptor);
    const grant = frozen.grants.find(f => f.source === 'caller' && 'checkProfiles' in f.grant && f.grant.checkProfiles.some(p => p.id === descriptor.id && p.revision === 1 && p.sha256 === descriptorSha))?.grant;
    must(current.schemaVersion === 3 && grant && 'checkProfiles' in grant, 'PE3_CHECK');
    const profile = grant.checkProfiles.find(p => p.id === descriptor.id)!;
    must(equal(profile.dependencyApprovalRefs, tools.installation.approvalRefs) && profile.dependencyApprovalRefs.length > 0, 'DEPENDENCY_AUTHORITY');
    const scopes = grant.scopes.filter(s => profile.inputScopeIds.includes(s.id));
    must(callerAuthorityAllows(frozen, current, {
        workspaceId: input.workspaceId, root: frozen.root, operation: 'check', relative: 'tsconfig.json', profile, requiredInputs: scopes.map(s => s.path)
    }), 'CHECK_PREPARATION_AUTHORITY');
    const identity = await rootIdentity(frozen.root.path);
    must(equal(identity, frozen.root), 'WORKSPACE_ROOT');
    const authorize = (relative: string) => must(callerAuthorityAllows(frozen, current, {
        workspaceId: input.workspaceId, root: identity, operation: 'check', relative: 'tsconfig.json', profile, requiredInputs: [relative]
    }), 'SOURCE_AUTHORITY');
    const manifest = await sourceInventory(identity.path, scopes, signal, authorize);
    const required = manifest.map(e => e.relative);
    must(['package.json', 'package-lock.json', 'tsconfig.json'].every(p => required.includes(p)), 'REQUIRED_INPUT');
    const authority = () => must(callerAuthorityAllows(frozen, current, {
        workspaceId: input.workspaceId, root: identity, operation: 'check', relative: 'tsconfig.json', profile, requiredInputs: required
    }), 'CHECK_AUTHORITY');
    authority();
    const parent = await rootIdentity(tools.workParent), ps = await fs.lstat(parent.path);
    must(parent.path === tools.workParent && ps.uid === process.getuid?.() && !(ps.mode & 0o077) && ![identity.path, tools.installation.root, tools.compiler.root].some(p => parent.path === p || parent.path.startsWith(p + '/') || p.startsWith(parent.path + '/')), 'PRIVATE_PARENT');
    const bundle=path.join(parent.path,'djob-'+callerId('cr').slice(3));
    const jobRoot = path.join(bundle, 'job'), control = path.join(bundle, 'control');
    const candidate = path.join(jobRoot, 'candidate'), dependencies = path.join(jobRoot, 'node_modules'), runtime = path.join(jobRoot, 'runtime'), scratch = path.join(jobRoot, 'scratch'), output = path.join(jobRoot, 'output');
    const selectedText=async(relative:string)=>{workspaceRelative(relative);const entry=manifest.find(e=>e.relative===relative);must(entry&&entry.size<=1048576,'CONFIG_INPUT_SCOPE');authorize(relative);signal?.throwIfAborted();const source=await noFollowFile(identity.path,relative),h=await fs.open(source.file,constants.O_RDONLY|constants.O_NOFOLLOW);try{const bytes=await h.readFile();must(callerHashBytes(bytes)===entry.sha256&&equal(stamp(source.st),stamp(await h.stat()))&&equal(stamp(source.st),stamp(await fs.lstat(source.file))),'SOURCE_CHANGED');return bytes.toString('utf8');}finally{await h.close();}};
    const readJson = async (f: string) => JSON.parse(await fs.readFile(f, 'utf8'));
    const manifestJson=JSON.parse(await selectedText('package.json')),lock=JSON.parse(await selectedText('package-lock.json'));
    const selected = [];
    for (const p of tools.installation.packages) {
        const location = p.location ?? 'node_modules/' + p.name;
        must(await fs.realpath(path.join(tools.installation.root, location)) === p.root && tools.installation.sources.some(a => a.root === p.root), 'INSTALLATION');
        selected.push({
            ...p, location, manifest: await readJson(path.join(p.root, 'package.json'))
        });
    }
    const graph = validateLockedGraph(manifestJson, lock, selected, descriptor.platform);
    // Explicit include/files prevent an unauthorized wildcard from silently shrinking.
    const chain = manifest.filter(e => e.relative.endsWith('.json')).map(e => ({
        relative: e.relative, sha256: e.sha256
    }));
    const chainOrder: Array<{
        relative: string;
        sha256: string;
    }> = [];
    const visited = new Set<string>();
    const inspectConfig = async (relative: string) => {
        if (visited.has(relative))
            return;
        visited.add(relative);
        const parsed = ts.parseConfigFileTextToJson(relative, await selectedText(relative));
        must(!parsed.error, 'CONFIG');
        const raw = parsed.config as {
            files?: string[];
            include?: string[];
            extends?: string | string[];
        };
        for (const field of ['files', 'include'] as const)
            for (const value of raw[field] ?? []) {
                const prefix = value.split(/[*?]/)[0].replace(/\/$/, '');
                const rel = path.posix.normalize(path.posix.join(path.posix.dirname(relative), prefix));
                if (field === 'files')
                    must(required.includes(rel), 'CONFIG_INPUT_SCOPE');
                else
                    must(scopes.some(s => s.kind === 'subtree' && (rel === s.path || rel.startsWith(s.path + '/'))), 'CONFIG_INCLUDE_SCOPE');
            }
        if (relative === 'tsconfig.json' && !raw.files && !raw.include && !raw.extends)
            throw new Error('UNAVAILABLE: implicit whole-root selection requires explicit approved include');
        for (const next of Array.isArray(raw.extends) ? raw.extends : raw.extends ? [raw.extends] : []) {
            let rel = path.posix.normalize(path.posix.join(path.posix.dirname(relative), next));
            if (!path.extname(rel))
                rel += '.json';
            await inspectConfig(rel);
        }
        const c = chain.find(c => c.relative === relative);
        must(c, 'CONFIG_CHAIN');
        chainOrder.push(c);
    };
    await inspectConfig('tsconfig.json');
    const testFiles = required.filter(f => f.endsWith('.test.ts'));
    must(input.kind !== 'tests' || testFiles.length > 0 && testFiles.length <= 60, 'TEST_INPUTS');
    const compiler = path.join(runtime, 'typescript'), node = path.join(runtime, 'node');
    const plan: CheckJob = ({
        version: 1, jobId: callerId('cj'), profileId: descriptor.id, draftDigest: callerHash(manifest), jobRoot, candidate, dependencies, runtime, scratch, output, control, executable: node, helper: tools.helper.path, argv: input.kind === 'typecheck' ? [path.join(compiler, 'lib/tsc.js'), '--noEmit', '--incremental', 'false', '--project', path.join(candidate, 'tsconfig.json')] : ['--import', 'tsx', '--test', '--test-concurrency=1', ...testFiles.map(f => path.join(candidate, f))], ...(input.kind === 'tests' ? {
            execution: TSX_EXECUTION
        } : {}), limits: input.limits
    });
    const pieces: string[] = [];
    let part: SourceEntry[] = [];
    for (const e of manifest) {
        if (Buffer.byteLength(JSON.stringify([...part, e])) > CHECK_SNAPSHOT_LIMITS.pieceBytes) {
            pieces.push(JSON.stringify(part));
            part = [];
        }
        part.push(e);
    }
    if (part.length)
        pieces.push(JSON.stringify(part));
    const manifestRef = [];
    for (const p of pieces)
        manifestRef.push(await input.storeManifest(p));
    const images: WorkspaceCheckSnapshot['toolchain']['images'] = {
        node: {
            path: node, sha256: tools.node.sha256
        }, compiler: {
            path: path.join(compiler, 'lib/typescript.js'), sha256: await fileHash(path.join(tools.compiler.root, 'lib/typescript.js'))
        }, gate: tools.gate, watchdog: {
            path: path.join(here, 'codingDjobWatchdog.ts'), sha256: descriptor.images['codingDjobWatchdog.ts']
        }, helper: tools.helper, observer: tools.observer, sandbox: {
            path: '/usr/bin/sandbox-exec', sha256: await fileHash('/usr/bin/sandbox-exec')
        }
    };
    const snapshot: WorkspaceCheckSnapshot = {
        kind: 'workspace-check-snapshot', version: 1, id: callerId('cs'), workspace: {
            ...identity, id: input.workspaceId
        }, origin, authority: {
            grants: frozen.grants.filter(f => f.source === 'caller').map(f => ({
                ref: {
                    owner: 'pe', id: f.grant.id, sha256: callerHash(f.grant)
                }, revision: f.grant.revision
            })), profile: {
                ref: {
                    owner: 'pe', id: profile.id, sha256: profile.sha256
                }, revision: profile.revision
            }, frozenSha: callerHash(frozen), peRevision: current.revision
        }, selection: {
            scopeIds: scopes.map(s => s.id), recipe: 'authorized-source/v1'
        }, configChain: chainOrder, packageLock: ['package.json', 'package-lock.json'].map(relative => ({
            relative, sha256: manifest.find(e => e.relative === relative)!.sha256
        })), dependencies: {
            approvalRefs: tools.installation.approvalRefs, installation: await rootIdentity(tools.installation.root), graphSha: callerHash(graph), inventorySha: callerHash(tools.installation.sources.map(s => ({
                root: s.root, inventory: s.identity.digest
            })))
        }, toolchain: {
            images, tsxSha: input.kind === 'tests' ? callerHash(descriptor) : null, esbuildSha: input.kind === 'tests' ? ESBUILD_SHA256 : null, platform: descriptor.platform, argvSha: callerHash(plan.argv), environmentSha: callerHash(codingCheckEnvironment(plan)), profileSha: callerHash(codingCheckProfile(plan))
        }, exclusions: CHECK_EXCLUSIONS, generatedInputs: [], manifestRef, manifestSha: callerHash(manifest), snapshotSha: '', createdAt: Date.now()
    };
    snapshot.snapshotSha = snapshotDigest(snapshot);
    parseWorkspaceCheckSnapshot(snapshot);
    const estimatedBytes = manifest.reduce((n, e) => n + e.size, 0) + tools.installation.sources.reduce((n, s) => n + s.identity.bytes, 0) + tools.compiler.identity.bytes + (await fs.lstat(tools.node.path)).size;
    must(estimatedBytes <= CHECK_SNAPSHOT_LIMITS.preparedBytes, 'PREPARED_CAPACITY');
    await fs.mkdir(bundle,{mode:0o700});
    await fs.mkdir(jobRoot, {
        mode: 0o700
    });
    await fs.mkdir(control, {
        mode: 0o700
    });
    for (const p of [candidate, runtime, scratch, output])
        await fs.mkdir(p, {
            mode: 0o700
        });
    await input.reserve({
        snapshot, manifest, manifestPieces: pieces, profile, descriptor, job: plan, bundle, scopes, sourceSha: callerHash(snapshot), inputBytes: estimatedBytes
    });
    // Exclusive no-follow copies, then one final selected-source revalidation.
    for (const entry of manifest) {
        signal?.throwIfAborted();
        const source = await noFollowFile(identity.path, entry.relative);
        must(equal(stamp(source.st), (({ relative, sha256, ...s }) => {
            void relative;
            void sha256;
            return s;
        })(entry)), 'SOURCE_CHANGED');
        const target = path.join(candidate, entry.relative);
        await fs.mkdir(path.dirname(target), {
            recursive: true, mode: 0o700
        });
        const h = await fs.open(source.file, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
            must(equal(stamp(source.st), stamp(await h.stat())), 'SOURCE_CHANGED');
            const b = await h.readFile();
            must(callerHashBytes(b) === entry.sha256 && equal(stamp(source.st), stamp(await h.stat())), 'SOURCE_CHANGED');
            await fs.writeFile(target, b, {
                flag: 'wx', mode: entry.mode
            });
        }
        finally {
            await h.close();
        }
        must(equal(stamp(source.st), stamp(await fs.lstat(source.file))) && await fileHash(target) === entry.sha256 && (await fs.lstat(target)).mode % 512 === entry.mode, 'COPY_CHANGED');
    }
    await verifyDependencyApprovals(tools.installation.sources, signal);
    const dep = await copyApprovedDependencies(tools.installation.sources, tools.installation.packages, dependencies, signal);
    must(!dep.files.some(f => /\.(node|dylib|so)$/.test(f.relative)), 'UNQUALIFIED_ADDON');
    if (input.kind === 'tests')
        await verifyTsxPackages(dependencies);
    await verifyDependencyApprovals([tools.compiler], signal);
    await copyCleanCheckSource(tools.compiler.root, compiler, tools.compiler.identity, signal);
    await fs.copyFile(tools.node.path, node, constants.COPYFILE_EXCL);
    await fs.chmod(node, 0o755);
    must(await fileHash(node) === tools.node.sha256, 'NODE_COPY');
    const copied = await inspectDependencySource(candidate), ci = await inspectDependencySource(compiler);
    const config = parseApprovedConfig(candidate, dependencies, compiler, 'tsconfig.json', copied, dep, ci);
    const files = new Set([...copied.files.filter(f => f.kind === 'file').map(f => path.join(candidate, f.relative)), ...dep.files.filter(f => f.kind === 'file').map(f => path.join(dependencies, f.relative)), ...ci.files.filter(f => f.kind === 'file').map(f => path.join(compiler, f.relative))]);
    for (const f of [...config.resolvedFiles, ...(input.kind === 'tests' ? testFiles.map(f => path.join(candidate, f)) : [])]) {
        const pre = ts.preProcessFile(await fs.readFile(f, 'utf8'));
        for (const module of pre.importedFiles) {
            if (module.fileName.startsWith('node:'))
                continue;
            const resolved = ts.resolveModuleName(module.fileName, f, {
                moduleResolution: ts.ModuleResolutionKind.NodeNext, module: ts.ModuleKind.NodeNext
            }, {
                fileExists: p => files.has(p), readFile: p => files.has(p) ? require('node:fs').readFileSync(p, 'utf8') : undefined
            }).resolvedModule;
            must(resolved && files.has(resolved.resolvedFileName), 'REQUIRED_MODULE_INPUT');
        }
    }
    must(equal(manifest, await sourceInventory(identity.path, scopes, signal)), 'SOURCE_CHANGED');
    must(equal(descriptor, await resolveWorkspaceCheckProfile(tools, input.kind)), 'TOOLCHAIN_CHANGED');
    authority();
    await readonly(candidate);
    /* Qualified dependency modes are sealed verbatim; Seatbelt denies their writes. */
    await readonly(runtime);
    const preparedBytes = copied.bytes + dep.bytes + ci.bytes + (await fs.lstat(node)).size;
    must(preparedBytes <= CHECK_SNAPSHOT_LIMITS.preparedBytes, 'PREPARED_CAPACITY');
    const job = await sealCodingCheckJob(plan);
    return {
        snapshot, manifest, manifestPieces: pieces, profile, descriptor, job, bundle, scopes, sourceSha: callerHash(snapshot), inputBytes: preparedBytes
    };
}
function callerHashBytes(bytes: Buffer) {
    return require('node:crypto').createHash('sha256').update(bytes).digest('hex') as string;
}
