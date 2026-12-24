"""Read the complete schema-3 target inside the public issuer's live carrier custody."""
from contextlib import ExitStack
from dataclasses import replace
from hashlib import sha256
import os
from pathlib import Path
import plistlib
import re
import stat
import subprocess

from desktop_release import native_identity_policy, source_inventory_digest, verify_release
from installed_controller_handoff import decode_official_cutover_binding
from installer_dependency_evidence import admit_dependency_evidence, dependency_path
from installer_issuer_runtime import FRAMEWORK, ISSUER_APP, ISSUER_RUNTIME, native_files, owned_issuer_files, verify_portable_runtime
from installer_runtime_members import release_tool_member
from installer_public_signing import require_runtime_members
from installer_release_description import DESCRIPTION_MEMBER, _parse, decode
from installer_signing_trust import SigningTrustError, parse_build_version, read_manifest_signing, verify_official_artifact
import installer_official_helper_pin as helper
import installer_public_delivery as delivery
from installer_update_policy import grant_path
import native_installation as installation
from rollback_kit import inventory, inventory_digest
from zeroos_doctor import proof_rows


_CONTROLLER = 'Contents/Resources/zeroos-controller.json'
_CUTOVER = 'Contents/Resources/zeroos-cutover.json'
_REFUSAL = 'The complete official installation package could not be verified.'


def _require(condition):
    if not condition:
        raise SigningTrustError(_REFUSAL)


def _read(path, limit):
    from installer_launcher_handoff import immutable_input
    return immutable_input(path, limit=limit, require_owner=False)


def kind_two_digest(apps, generated):
    """Exact final inventories, with the two byte-checked generated controller rows omitted."""
    _require(set(apps) == set(installation.APPS) and set(generated) == {_CONTROLLER, _CUTOVER})
    tagged = []
    remaining = set(generated)
    for app in sorted(installation.APPS):
        rows = apps[app]
        _require([r['path'] for r in rows] == sorted({r['path'] for r in rows}))
        for row in rows:
            relative = row['path']
            if app == 'zeroOS.app' and relative in generated:
                raw = generated[relative]
                _require(row['type'] == 'file' and row['bytes'] == len(raw)
                         and row['sha256'] == sha256(raw).hexdigest())
                remaining.remove(relative)
            else:
                tagged.append({'app':app, **row})
    _require(not remaining)
    return inventory_digest(tagged)


def _stamp(package_fd):
    """Bound memory and open descriptors while checking the namespace used by named Mac APIs."""
    digest = sha256()
    device = os.fstat(package_fd).st_dev
    count = 0

    def visit(directory, depth, issuer_path=None):
        nonlocal count
        _require(depth <= 128)
        before = os.fstat(directory)
        names = sorted(os.listdir(directory))
        count += len(names)
        _require(count <= 250000)
        for name in names:
            child_issuer_path = None
            if issuer_path is not None:
                child_issuer_path = issuer_path + name
                if child_issuer_path.startswith(ISSUER_RUNTIME.as_posix() + '/'):
                    # The complete native projection is checked against the qualified framework below.
                    _require(not release_tool_member(child_issuer_path))
                else:
                    require_runtime_members((child_issuer_path,))
                child_issuer_path += '/'
            elif depth == 0 and name == ISSUER_APP:
                child_issuer_path = ''
            info = os.stat(name, dir_fd=directory, follow_symlinks=False)
            _require(info.st_dev == device and info.st_uid in (0, os.getuid()))
            state = (info.st_dev, info.st_ino, *delivery._metadata(info))
            key = os.fsencode(name)
            digest.update(len(key).to_bytes(4, 'big') + key + repr(state).encode('ascii') + b'\0')
            if stat.S_ISDIR(info.st_mode):
                sub = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
                try:
                    _require(os.path.samestat(info, os.fstat(sub)))
                    visit(sub, depth+1, child_issuer_path)
                finally:
                    os.close(sub)
                digest.update(b'/')
            else:
                _require(stat.S_ISLNK(info.st_mode) or
                         (stat.S_ISREG(info.st_mode) and info.st_nlink == 1))
        _require(delivery._metadata(os.fstat(directory)) == delivery._metadata(before))

    visit(package_fd, 0)
    return digest.digest()


def _verify_app_signature(app, expected, actual):
    verify_official_artifact(expected, actual, app.name, app)
    def display(*args):
        return subprocess.run(['/usr/bin/codesign', '--display', '--arch', 'arm64', *args, str(app)],
                              stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=30,
                              env={'PATH':'/usr/bin:/bin', 'LC_ALL':'C'})
    details = display('--verbose=4')
    flags = re.findall(rb'^CodeDirectory v=\S+ size=\d+ flags=0x([0-9a-f]+)\(', details.stderr, re.M)
    _require(len(flags) == 1 and int(flags[0], 16) == 0x10000)
    raw = display('--entitlements', '-', '--xml').stdout
    entitlements = plistlib.loads(raw) if raw else {}
    wanted = {'com.apple.security.device.audio-input':True} if app.name == 'ZER0.app' else {}
    _require(type(entitlements) is dict and plistlib.dumps(entitlements) == plistlib.dumps(wanted))


def _verified_apps(package, manifest, expected, runtime, engine):
    profile = manifest['releaseProfile']
    line = read_manifest_signing(manifest)
    _require(expected == line)
    actual = {}
    signed_builds = {}
    for app in installation.APPS:
        bundle = package/app
        rows = inventory(bundle)
        require_runtime_members(row['path'] for row in rows)
        _require(installation.encoded(rows) == installation.encoded(manifest['apps'][app]))
        _verify_app_signature(bundle, expected, line)
        info = plistlib.loads(_read(bundle/'Contents/Info.plist', 65536))
        _require(info.get('CFBundleIdentifier') == dict(expected.identifiers)[app]
                 and info.get('CFBundleExecutable') == Path(app).stem
                 and info.get('CFBundlePackageType') == 'APPL'
                 and info.get('CFBundleVersion') == profile['buildVersion']
                 and info.get('ZeroOSIdentity') == native_identity_policy(profile['identity']))
        signed_builds[app] = info['CFBundleVersion']
        actual[app] = rows
    verified = helper.verify_viewer_helper(package/'ZER0.app', manifest['keyHelper'], expected)
    pin = manifest['keyHelper']
    _require(verified.identity == pin['sha256']+':'+pin['cdhash'])
    _require(parse_build_version(signed_builds['ZER0.app']) >= verified.minimum_peer_build)
    identifier, frontend = profile['releaseID'], profile['frontendDigest']
    config = {'schema':2, 'layout':'application-support', 'releaseID':identifier, 'frontendDigest':frontend,
              'runtimeInventorySha256':manifest['runtimeInventorySha256'],
              'backendManifestSha256':sha256(_read(runtime/'backend-release.json', 65536)).hexdigest(),
              'controllerIntentsSha256':profile['controllerIntentsSha256'],
              'controllerStartupSha256':sha256(_read(runtime/'scripts/controller_startup.py', 4*1024*1024)).hexdigest()}
    cutover_raw = _read(package/'zeroOS.app'/_CUTOVER, 4096)
    binding = decode_official_cutover_binding(cutover_raw)
    issuer = binding['issuer']
    _require(issuer['identifier'] == dict(expected.identifiers)['issuer'] and issuer['minimumEngine'] <= engine)
    cutover = {'schema':2, 'releaseID':identifier, 'inventorySHA256':manifest['runtimeInventorySha256'],
               'frontendDigest':frontend, 'qualification':False, 'issuer':issuer}
    generated = {_CONTROLLER:installation.encoded(config), _CUTOVER:installation.encoded(cutover)}
    viewer_raw = _read(package/'ZER0.app/Contents/Resources/zer0-release.json', 4096)
    _require(viewer_raw == installation.encoded({'schema':2,'releaseID':identifier,'frontendDigest':frontend}))
    _require(cutover_raw == generated[_CUTOVER] and _read(package/'zeroOS.app'/_CONTROLLER, 4096) == generated[_CONTROLLER])
    return kind_two_digest(actual, generated)


def _verify_issuer_dependencies(package, runtime, rows, evidence, manifest):
    portable = package/ISSUER_APP/ISSUER_RUNTIME
    # W4 fixes the framework digest, exact output names, and complete byte equality of each copy.
    signed=manifest['releaseProfile'].get('ownedPython')
    _require(type(signed) is dict and signed.get('team')==read_manifest_signing(manifest).team)
    verify_portable_runtime(portable,runtime,signed)
    for name, (_, source) in owned_issuer_files(runtime,signed).items():
        relative = source.relative_to(runtime).as_posix()
        source_row = rows[relative]
        evidence.check_row(relative, source_row)
        copied = (portable/name).lstat()
        # The public producer flattens these files and sets mode 0555, independent of source mode.
        _require(source_row['type'] == 'file' and stat.S_ISREG(copied.st_mode)
                 and stat.S_IMODE(copied.st_mode) == 0o555 and copied.st_size == source_row['bytes'])


def _verify_runtime(package, manifest, *, fresh_package_fd=None):
    profile = manifest['releaseProfile']
    _require({p.name for p in (package/'releases').iterdir()} == {profile['releaseID']})
    runtime = package/'releases'/profile['releaseID']
    proof = package/'release-inventory.json'
    raw = _read(proof, 16*1024*1024)
    _require(sha256(raw).hexdigest() == manifest['runtimeInventorySha256'])
    rows = proof_rows(raw)
    dependencies = {name for name in rows if dependency_path(name)}
    from installer_runtime_contents import DESCRIPTOR, MAX_DESCRIPTOR, RUNTIME, verified_descriptor
    ai = {name for name in rows if name.partition('/')[0].casefold() == RUNTIME}
    if ai or DESCRIPTOR in rows:
        _require(all(name.partition('/')[0] == RUNTIME for name in ai))
        verified_descriptor(_read(runtime/DESCRIPTOR, MAX_DESCRIPTOR), list(rows.values()))
        dependencies.update(ai)
    require_runtime_members((name for name in rows if name not in dependencies or release_tool_member(name)), rows=rows)
    approved_sha = profile['qualifiedInventorySha256']
    qualified_name = 'qualified-input-inventory.json'
    _require(rows.get(qualified_name, {}).get('sha256') == approved_sha)
    evidence = admit_dependency_evidence(_read(runtime/qualified_name, 16*1024*1024), approved_sha)
    evidence.check_release_rows(rows)
    source = manifest['sourceBinding']
    _require(all(source[key] == profile[key] for key in ('productCommit', 'productTree')))
    product = _parse(_read(runtime/'product-source-inventory.json', 16*1024*1024))
    _require(type(product) is dict and product and source_inventory_digest(product) == profile['productInventorySha256'])
    for hashes in (product, source['controllerSourceHashes']):
        _require(dependencies.isdisjoint(hashes))
        for path, digest in hashes.items():
            _require(rows.get(path, {}).get('type') == 'file' and rows[path]['sha256'] == digest)
    adapter = 'scripts/native_installation.py'
    adapter_pin = manifest['installationProfile']['installationToolSha256']
    _require(rows.get(adapter, {}).get('type') == 'file' and rows[adapter]['sha256'] == adapter_pin
             and sha256(_read(runtime/adapter, 4*1024*1024)).hexdigest() == adapter_pin)
    options = {} if fresh_package_fd is None else {'_fresh_package_fd':fresh_package_fd}
    verify_release(runtime, proof, profile=profile, context='pristine', **options)
    _verify_issuer_dependencies(package, runtime, rows, evidence, manifest)
    return runtime


def verify_held_package(held, sealed_members, *, remember_stamp=None, fresh_only=False):
    """Return the manifest, incoming reference and measured running issuer only while custody is live."""
    try:
        _require(type(held) is delivery._HeldDelivery)
        held.check_current()
        with ExitStack() as stack:
            local = replace(held, held=stack)
            package = held.package
            _require(os.path.samestat(package.lstat(), os.fstat(held.package_fd)))
            names = {*installation.APPS, ISSUER_APP, 'releases', 'release-inventory.json', 'installation-package.json'}
            _require(set(os.listdir(held.package_fd)) == names)
            # Fixed package roots and manifest must not redirect independently of the held carrier.
            for name in sorted(names):
                fd = delivery._pin(stack, held.package_fd, name, directory=name not in ('release-inventory.json', 'installation-package.json'))
                _require(os.path.samestat(os.fstat(fd), (package/name).lstat()))
                if name == 'installation-package.json':
                    _require(os.pread(fd, len(held.raw)+1, 0) == held.raw)
                elif name == ISSUER_APP:
                    _require(os.path.samestat(os.fstat(fd), os.fstat(held.issuer_fd)))
            initial = _stamp(held.package_fd)
            manifest, incoming, running = delivery._bound_issuer(local, sealed_members)
            _require(not os.path.lexists(grant_path(package)))
            release_fd = delivery._pin(stack, held.package_fd, 'releases', directory=True)
            delivery._pin(stack, release_fd, manifest['releaseID'], directory=True)
            fresh_fd = held.package_fd if fresh_only and remember_stamp is not None else None
            if fresh_fd is not None:
                _require(delivery._read_only(held))
            runtime = _verify_runtime(package, manifest, fresh_package_fd=fresh_fd)
            digest = _verified_apps(package, manifest, held.signing, runtime, running['engine'])
            _require(decode(sealed_members[DESCRIPTION_MEMBER])['appsPayloadSha256'] == digest)
            _require(_stamp(held.package_fd) == initial)
            if fresh_fd is not None:
                _require(delivery._read_only(held))
        held.check_current()
        if remember_stamp is not None:
            remember_stamp(initial)
        return manifest, incoming, running
    except (OSError, ValueError, RuntimeError, TypeError, KeyError, AttributeError,
            RecursionError, subprocess.SubprocessError, plistlib.InvalidFileException):
        raise SigningTrustError(_REFUSAL) from None
