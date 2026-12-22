"""S5 staging of the helper lock and the final kind-2 package manifest. Build use only."""
from contextlib import ExitStack
from contextvars import ContextVar
from hashlib import sha256
import fcntl
import os
from pathlib import Path
import re
import stat
import subprocess
import uuid

import installer_official_helper_pin as helper
import installer_official_package as package_reader
import installer_issuer_profile as issuer_profile
import key_helper_pin
import native_installation as installation
from installer_issuer_runtime import ISSUER_APP, ISSUER_PROFILE, file_pin, issuer_entry, public_issuer_bundle
from installer_public_delivery import _pin
from installer_release_description import DESCRIPTION_MEMBER, decode, verify_carried
from installer_signing_trust import official_requirement, parse_build_version, verify_official_artifact
from installer_starting_release import _validate_manifest
from installer_update_policy import _target_matches, grant_path
from rollback_kit import encoded, inventory


_LOCK = 'zeroos-key-helper-component.json'


_private_stage_viewer = ContextVar('private_stage_viewer')


def _event_evidence(release, number, name):
    from installer_release_freeze import read_input
    from installer_release_description import _parse
    _, body, state = release.journal._loaded()
    _require(state['completed'] == 5)
    event, = (event for event in body['events'] if event[:2] == ['complete', number])
    path = release.workspace / f'stage-{number}-{name}.evidence.json'
    raw = read_input(path,4*1024*1024)
    _require(sha256(raw).hexdigest() == event[4])
    result = _parse(raw)
    _require(result['stage'] == number and result['name'] == name)
    return event[3], result


def _s4_inputs(release, viewer, expected):
    """Re-admit the reviewed plan and its completed stage-2 result inside the stage-6 workspace."""
    from installer_signing_journal import Journal
    from installer_signing_receipt import ReceiptStore
    if type(getattr(release, 'journal', None)) is not Journal or type(release.journal.store) is not ReceiptStore:
        raise ValueError('Authenticated S4 helper compile and final signed leaf evidence is unavailable.')
    from installer_release_command import _recorded_inputs
    from installer_release_freeze import read_input
    from installer_s4_emitter import plan_inputs
    from installer_release_description import _parse
    bound = _private_stage_viewer.get((release,release.workspace/'stage-6-package/ZER0.app'))
    _require(release.workspace == release.journal.store.directory and
             bound==(release,viewer) and expected == release.inputs['expected'])
    first, _ = _event_evidence(release,1,'inputs')
    _require(first == sha256(_recorded_inputs(release.inputs)).hexdigest())
    _, leaves = _event_evidence(release,2,'leaves')
    plan_raw = read_input(release.workspace/'s4-plan.json',65536)
    _require(sha256(plan_raw).hexdigest() == release.inputs['s4PlanDigest'])
    checkpoint = {k:release.inputs[k] for k in ('gitBase','p1PackageSHA256','nativeAdapterPackageSHA256')}
    plan = plan_inputs(_parse(plan_raw), expected, checkpoint, leaves['attempt'],release.inputs['releaseProfile']['buildVersion'])
    pin = helper._pin(encoded(leaves['helper']),expected)
    component = helper.read_component(package_reader._read(viewer/'Contents/Resources'/_LOCK,1024))
    _require(component.sha256 == pin['sha256'] and component.generation == plan['helperGeneration']
             and component.minimum_peer_build == plan['minimumPeerBuild'])
    return component.generation, component.minimum_peer_build, component.sha256


def build_stage_package(release, previous, out):
    """Copy journal-bound final components and publish their schema-3 clean-install manifest."""
    import tempfile
    from restore_promotion import rename_excl
    if (previous != release.workspace/'stage-5-issuer' or out != release.workspace/'stage-6-package'
            or release.journal.store.read() is None or release.journal.state()['completed'] != 5):
        raise ValueError('Stage 6 needs the completed issuer stage.')
    with tempfile.TemporaryDirectory(prefix='.stage-6-',dir=release.workspace) as private:
        stage = Path(private)/out.name
        token = _private_stage_viewer.set((release,stage/'ZER0.app'))
        try:
            evidence = _assemble_stage_package(release,previous,stage)
            rename_excl(stage,out)
        finally:
            _private_stage_viewer.reset(token)
        return evidence


def _assemble_stage_package(release, previous, out):
    import shutil
    from installer_release_command import measure
    from installer_release_description import _parse
    from installer_release_freeze import copy_stage_tree, read_input
    from rollback_kit import inventory_digest
    pair = release.workspace/'stage-4-apps'
    pair_digest, apps = _event_evidence(release,4,'apps')
    issuer_digest, issuer = _event_evidence(release,5,'issuer')
    # 205 X4 + X9: stage 5 checked the built engine against the journaled lock and recorded its inputs.
    engine = issuer.pop('engine', None)
    _require(type(engine) is dict and engine.get('lockSHA256') == release.inputs['locks']['engineLock']
             and engine.get('engineVersion') == release.inputs['engineVersion'])
    pair_rows, issuer_rows = inventory(pair),inventory(previous)
    _require(inventory_digest(pair_rows) == pair_digest and inventory_digest(issuer_rows) == issuer_digest)
    matched_raw = read_input(pair/'paired-build-manifest.json',16*1024*1024)
    matched = _parse(matched_raw)
    rid = release.inputs['releaseProfile']['releaseID']
    runtime = pair/'releases'/rid
    profile = _parse(read_input(runtime/'scripts/release-profiles'/(rid+'.json'),1024*1024))
    _require(all(profile[k] == release.inputs['releaseProfile'][k] for k in ('releaseID','buildVersion','productCommit','productTree')))
    inventory_pin = measure(pair/'release-inventory.json')
    matched_pin = sha256(matched_raw).hexdigest()
    pin = matched['productionSigning']['keyHelper']
    _, leaves = _event_evidence(release,2,'leaves')
    _require(pin == leaves['helper'] and apps == dict(stage=4,name='apps',matchedManifestSha256=matched_pin,
             runtimeInventorySha256=inventory_pin,team=release.inputs['expected'].team,
             keyHelper=pin['sha256']+':'+pin['cdhash'],minimumEngine=matched['productionSigning']['minimumEngine'])
             and matched['productionSigning']['team'] == apps['team'])
    _require(matched['productSourceCommit'] == profile['productCommit'] and matched['productSourceTree'] == profile['productTree'])
    source = dict(productCommit=profile['productCommit'],productTree=profile['productTree'],
                  controllerSourceHashes=matched['controllerSourceHashes'])
    layout = dict(schema=2,layout='application-support',baseCommit=source['productCommit'],baseTree=source['productTree'],
                  frontendDigest=profile['frontendDigest'],controllerReleaseSourceSha256=source['controllerSourceHashes']['native/zeroos/ControllerRelease.swift'],
                  installationToolSha256=measure(runtime/'scripts/native_installation.py'),
                  deployment=dict(kind='current-account-retained',applications='/Applications'))
    fields = dict(layout='application-support',releaseID=rid,frontendDigest=profile['frontendDigest'],releaseProfile=profile,
                  installationProfile=layout,matchedManifestSha256=matched_pin,sourceBinding=source,signing=release.inputs['signing'])
    out.mkdir(mode=0o755)
    (out/'releases').mkdir()
    shutil.copymode(pair/'releases',out/'releases')
    members = [*installation.APPS,'releases/'+rid,'release-inventory.json']
    for member in members:
        src, dest = pair/member,out/member
        if member == 'release-inventory.json':
            shutil.copyfile(src,dest)
            shutil.copymode(src,dest)
        else:
            copy_stage_tree(src,dest)
    shutil.copytree(previous/ISSUER_APP,out/ISSUER_APP,symlinks=True)
    def selected(row, names):
        return any(row['path'] == name or row['path'].startswith(name+'/') for name in names)
    copied = [row for row in inventory(out) if row['path'] != '.']
    wanted = [row for row in pair_rows if row['path']=='releases' or selected(row,members)]
    wanted += [row for row in issuer_rows if selected(row,[ISSUER_APP])]
    _require(copied == sorted(wanted,key=lambda row:row['path']))
    raw = read_input(out/ISSUER_APP/'Contents/Resources'/DESCRIPTION_MEMBER,16384)
    description = decode(raw)
    _require(description['starts'] == [] and description['steps'] == [] and sha256(raw).hexdigest()==issuer['descriptionSHA256'])
    digest = write_manifest(out, fields, release.inputs['expected'], {DESCRIPTION_MEMBER:raw}, release, issuer_evidence=issuer)
    value_raw = read_input(out/'installation-package.json',4*1024*1024)
    value = _parse(value_raw)
    _require(sha256(value_raw).hexdigest() == digest and value['keyHelper'] == pin
             and issuer == dict(stage=5,name='issuer',engineVersion=release.inputs['engineVersion'],
                                descriptionSHA256=sha256(raw).hexdigest(),**value['cutover']))
    _require(measure(pair) == pair_digest and measure(previous) == issuer_digest)
    return {'manifestSHA256':digest}


def _require(ok):
    if not ok:
        raise ValueError('The official package build inputs differ.')


def _rehearsal_prefix(output_name):
    return '.package-stage-rehearsal-' + sha256(os.fsencode(output_name)).hexdigest() + '-'


def _publication_witness(stage, info):
    binding = f'{stage}:{info.st_dev}:{info.st_ino}'.encode('ascii')
    return '.package-stage-witness-' + sha256(binding).hexdigest()


def _same_entry(directory, name, info):
    try:
        current = os.stat(name, dir_fd=directory, follow_symlinks=False)
    except FileNotFoundError:
        return False
    return os.path.samestat(current, info)


def _recover_rehearsal_stages(parent, output_name):
    """Retire only this output's paired, unlocked rehearsal staging links."""
    directory = os.open(parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        prefix = _rehearsal_prefix(output_name)
        for stage in os.listdir(directory):
            if not stage.startswith(prefix) or not re.fullmatch('[0-9a-f]{32}', stage[len(prefix):]):
                continue
            try:
                entry = os.stat(stage, dir_fd=directory, follow_symlinks=False)
                if not stat.S_ISREG(entry.st_mode) or entry.st_uid != os.geteuid():
                    continue
                if not _same_entry(directory, _publication_witness(stage, entry), entry):
                    continue
                fd = os.open(stage, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=directory)
            except FileNotFoundError:
                continue
            try:
                info = os.fstat(fd)
                if not os.path.samestat(entry, info):
                    continue
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    continue
                info = os.fstat(fd)
                witness = _publication_witness(stage, info)
                if not (_same_entry(directory, stage, info) and _same_entry(directory, witness, info)):
                    continue
                if info.st_nlink != 2 and not (info.st_nlink == 3 and _same_entry(directory, output_name, info)):
                    continue
                _require(os.path.samestat(parent.lstat(), os.fstat(directory)))
                os.unlink(witness, dir_fd=directory)
                os.unlink(stage, dir_fd=directory)
                os.fsync(directory)
            finally:
                os.close(fd)
    finally:
        os.close(directory)


def _publish(parent, name, raw, *, rehearsal=False):
    """Publish a complete new artifact once; never replace an existing build output."""
    directory = os.open(parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    prefix = _rehearsal_prefix(name) if rehearsal else '.package-stage-'
    temp = prefix + uuid.uuid4().hex
    try:
        fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
        try:
            info = os.fstat(fd)
            witness = None
            try:
                if rehearsal:
                    # Keep the writer lock through the final link and removal of both private names.
                    fcntl.flock(fd, fcntl.LOCK_EX)
                    proof = _publication_witness(temp, info)
                    os.link(temp, proof, src_dir_fd=directory, dst_dir_fd=directory, follow_symlinks=False)
                    witness = proof
                with open(fd, 'wb', closefd=False) as stream:
                    stream.write(raw)
                    stream.flush()
                    os.fchmod(fd, 0o644)
                    os.fsync(fd)
                _require(os.path.samestat(parent.lstat(), os.fstat(directory)) and _same_entry(directory, temp, info))
                os.link(temp, name, src_dir_fd=directory, dst_dir_fd=directory, follow_symlinks=False)
            finally:
                if witness is not None and _same_entry(directory, witness, info):
                    os.unlink(witness, dir_fd=directory)
                if _same_entry(directory, temp, info):
                    os.unlink(temp, dir_fd=directory)
        finally:
            os.close(fd)
        os.fsync(directory)
    finally:
        os.close(directory)


def _measure(viewer, expected, s4):
    generation, minimum_peer_build, signed_digest = s4
    _require(viewer.name == 'ZER0.app' and viewer.resolve(strict=True) == viewer)
    with ExitStack() as stack:
        root = os.open(viewer.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        stack.callback(os.close, root)
        member = _pin(stack, root, viewer.name, directory=True)
        for part in ('Contents', 'Helpers'):
            member = _pin(stack, member, part, directory=True)
        name = Path(key_helper_pin.HELPER_RELATIVE).name
        _require(os.listdir(member) == [name])
        fd = _pin(stack, member, name, directory=False)
        info = os.fstat(fd)
        _require(0 < info.st_size <= key_helper_pin.MAX_HELPER and info.st_mode & stat.S_IXUSR)
        raw = os.pread(fd, info.st_size+1, 0)
        digest = sha256(raw).hexdigest()
        _require(digest == signed_digest and len(raw) == info.st_size)
        code = key_helper_pin.code_signature(raw)
        lock = helper.canonical_lock(digest, generation, minimum_peer_build)
        pin = {'schema':2, 'kind':'developer-id', 'team':expected.team, 'role':'helper',
               'identifier':code['identifier'], 'helperVersion':generation, 'arch':'arm64',
               'size':len(raw), 'sha256':digest, 'cdhash':code['cdhash'], 'codeDirectoryFlags':code['flags'],
               'componentLockSHA256':sha256(lock).hexdigest()}
        helper._pin(encoded(pin), expected)
        observed = helper.observe_signature(fd, official_requirement(expected, 'helper'))
        _require(type(observed) is helper.HelperSignature and observed.satisfies_external is True
                 and observed.sealed_requirement == helper.compiled_helper_requirement(expected)
                 and observed.sha256 == digest and observed.cdhash == code['cdhash'])
    return lock, pin


def build_signed_component(plan, *, source_root, viewer, signing, source_checkpoint, attempt,
                           viewer_build, approved_plan_sha256, signing_certificate_sha1):
    """Build K1 in the admitted private viewer staging tree, before its parent seal."""
    from installer_s4_controller import S4Controller

    viewer = Path(viewer).absolute()
    resources = viewer/'Contents/Resources'
    _require(resources.resolve(strict=True) == resources and not os.path.lexists(viewer/'Contents/_CodeSignature'))
    _require(not os.path.lexists(resources/_LOCK))
    with S4Controller.begin(plan, source_root=source_root, viewer=viewer, signing=signing,
                            source_checkpoint=source_checkpoint, attempt=attempt,
                            viewer_build=viewer_build, approved_plan_sha256=approved_plan_sha256,
                            signing_certificate_sha1=signing_certificate_sha1) as controller:
        controller.compile()
        controller.sign()
        result = controller.result_for(controller, viewer, signing, attempt)
        lock, pin = _measure(viewer, signing, result)
        _publish(resources, _LOCK, lock)
        return pin


def place_frozen_component(plan, *, raw, viewer, signing):
    """205 X32: place the prior release's kept signed K1 bytes instead of compiling; nothing is signed here.

    The caller has bound raw to the prior release's productionSigning.keyHelper and checked the plan floor.
    """
    viewer = Path(viewer).absolute()
    resources = viewer/'Contents/Resources'
    helpers = viewer/'Contents/Helpers'
    _require(type(raw) is bytes and 0 < len(raw) <= key_helper_pin.MAX_HELPER)
    _require(resources.resolve(strict=True) == resources and helpers.resolve(strict=True) == helpers
             and not os.path.lexists(viewer/'Contents/_CodeSignature') and not os.path.lexists(resources/_LOCK)
             and os.listdir(helpers) == [])
    directory = os.open(helpers, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fd = os.open(Path(key_helper_pin.HELPER_RELATIVE).name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                     0o700, dir_fd=directory)
        try:
            os.fchmod(fd, 0o755)
            _require(os.write(fd, raw) == len(raw))
            os.fsync(fd)
        finally:
            os.close(fd)
    finally:
        os.close(directory)
    lock, pin = _measure(viewer, signing, (plan['helperGeneration'], plan['minimumPeerBuild'], sha256(raw).hexdigest()))
    _publish(resources, _LOCK, lock)
    return pin


def prepare_component(viewer, expected, compile_record):
    """Insert K1 in the unsigned staging bundle after signing the final helper, before app sealing."""
    viewer = Path(viewer).absolute()
    s4 = _s4_inputs(compile_record, viewer, expected)
    resources = viewer/'Contents/Resources'
    _require(resources.resolve(strict=True) == resources and not (viewer/'Contents/_CodeSignature').exists())
    lock, pin = _measure(viewer, expected, s4)
    _publish(resources, _LOCK, lock)
    return pin


def _issuer_pins(package, expected):
    entry = issuer_entry(package)
    bundle, version = public_issuer_bundle(entry)
    verify_official_artifact(expected, expected, 'issuer', bundle)
    profile = bundle/ISSUER_PROFILE
    raw = issuer_profile._command('/usr/bin/codesign','--display','--entitlements','-','--xml',str(bundle))
    entitlements = issuer_profile.journal_entitlements(raw)
    _require(entitlements[issuer_profile._TEAM] == expected.team)
    profile_pin, certificates = issuer_profile._approved_profile(profile, entitlements, all_devices=True)
    issuer_profile._check_signing_certificate(bundle, certificates, issuer_profile._command)
    display = subprocess.run(['/usr/bin/codesign','--display','--verbose=4','--arch','arm64',str(bundle)],
                             stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=30,
                             env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
    cdhash = re.findall(rb'^CDHash=([a-f0-9]{40})$', display.stderr, re.M)
    _require(len(cdhash) == 1)
    return parse_build_version(version), {'issuerSHA256':file_pin(entry)[0], 'issuerCDHash':cdhash[0].decode('ascii'),
                                         'issuerProfileSHA256':profile_pin}


def write_manifest(package, manifest_fields, expected, sealed_members, compile_record, *, issuer_evidence=None):
    """Finish S5 after the final product signatures and issuer seal; output must be absent."""
    package = Path(package).absolute()
    viewer = package/'ZER0.app'
    s4 = _s4_inputs(compile_record, viewer, expected)
    _require(package.resolve(strict=True) == package and not os.path.lexists(grant_path(package)))
    names = {*installation.APPS, ISSUER_APP, 'releases', 'release-inventory.json'}
    _require(set(os.listdir(package)) == names)
    fd = os.open(package, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        before = package_reader._stamp(fd)
        lock, pin = _measure(viewer, expected, s4)
        _require(package_reader._read(viewer/'Contents/Resources'/_LOCK, 1024) == lock)
        raw = sealed_members[DESCRIPTION_MEMBER]
        description = decode(raw)
        verify_carried(description, {key:value for key, value in sealed_members.items() if key != DESCRIPTION_MEMBER})
        _require(package_reader._read(package/ISSUER_APP/'Contents/Resources'/DESCRIPTION_MEMBER, 16384) == raw)
        engine, cutover = _issuer_pins(package, expected)
        if issuer_evidence is not None:
            _require(issuer_evidence == dict(stage=5,name='issuer',engineVersion=str(engine),
                     descriptionSHA256=sha256(raw).hexdigest(),**cutover))
        generated = {'schema':3, 'apps':{app:inventory(package/app) for app in installation.APPS},
                     'keyHelper':pin, 'releaseDescriptionSHA256':sha256(raw).hexdigest(), 'cutover':cutover,
                     'runtimeInventorySha256':sha256(package_reader._read(package/'release-inventory.json', 16*1024*1024)).hexdigest()}
        _require(type(manifest_fields) is dict and not generated.keys() & manifest_fields.keys())
        value = {**manifest_fields, **generated}
        _validate_manifest(value, expected)
        _require(_target_matches(description, value))
        runtime = package_reader._verify_runtime(package, value)
        _require(package_reader._verified_apps(package, value, expected, runtime, engine) == description['appsPayloadSha256'])
        _require(package_reader._stamp(fd) == before and os.path.samestat(package.lstat(), os.fstat(fd)))
        manifest = installation.encoded(value)
        _require(len(manifest) <= 4*1024*1024)
        _publish(package, 'installation-package.json', manifest)
        return sha256(manifest).hexdigest()
    finally:
        os.close(fd)


class _ImageToolStopPending(ValueError):
    """The build never reclaimed its helper and must retain the private workspace."""


def _run_image_command(command, work, seconds):
    """Keep the group leader unreaped until its native command reports success or aborts."""
    import select
    import signal
    import sys
    import tempfile
    # hdiutil and any helper inherit this private session. A one-byte result
    # comes from its leader, never from stdout that an attached helper may hold.
    supervisor = ('import os,subprocess,sys\n'
                  'status = subprocess.run(sys.argv[2:]).returncode\n'
                  'os.write(int(sys.argv[1]), b"1" if status == 0 else b"0")\n')
    with ExitStack() as stack:
        read_fd, write_fd = os.pipe()
        stack.callback(os.close, read_fd)
        report = stack.enter_context(os.fdopen(write_fd,'wb'))
        output = stack.enter_context(tempfile.TemporaryFile(dir=work))
        proc = subprocess.Popen([sys.executable,'-I','-S','-B','-c',supervisor,str(write_fd),*command],
                                stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.DEVNULL,
                                start_new_session=True, pass_fds=(write_fd,),
                                env={'PATH':'/usr/bin:/bin', 'LC_ALL':'C', 'TMPDIR':str(work)})
        try:
            report.close()
            if not select.select([read_fd], [], [], seconds)[0]:
                raise ValueError('The disk image tool timed out.')
            if os.read(read_fd, 1) != b'1':
                raise ValueError('The disk image tool did not complete successfully.')
            output.seek(0)
            raw = output.read(16 * 1024 * 1024 + 1)
            _require(len(raw) <= 16 * 1024 * 1024)
            proc.wait(timeout=5)
            return raw
        except BaseException:
            # Until wait succeeds the leader's PID cannot be reused, even if
            # the native command already returned and its worker stayed alive.
            if proc.returncode is None:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    raise _ImageToolStopPending('The build stopped before its private worker was reaped.') from None
            raise


def _image_tool(*arguments, work):
    # The full offline runtime can take longer to compress than an inspection.
    limit = {'create':3600, 'convert':3600, 'info':30, 'detach':60}.get(arguments[0],300)
    return _run_image_command(['/usr/bin/hdiutil', *arguments], work, limit)


def _private_attachments(work):
    import plistlib
    info = plistlib.loads(_image_tool('info', '-plist', work=work))
    _require(type(info) is dict and type(info.get('images')) is list)
    private = {}
    for image in info['images']:
        _require(type(image) is dict)
        path = image.get('image-path')
        if type(path) is not str:
            continue
        backing = Path(path)
        # Only consult filesystem metadata for this build's own paths. Apple
        # can report either spelling for macOS's standard private directories.
        if backing.is_absolute() and backing.parts[1:2] in (('tmp',), ('var',)):
            backing = Path('/private', *backing.parts[1:])
        if not backing.is_absolute() or work not in backing.parents or '..' in backing.parts:
            continue
        _require(work in backing.resolve().parents)
        entities = image.get('system-entities')
        _require(type(entities) is list)
        devices = [row['dev-entry'] for row in entities if type(row) is dict
                   and type(row.get('dev-entry')) is str and re.fullmatch(r'/dev/disk[0-9]+',row['dev-entry'])]
        _require(bool(devices))
        for device in devices:
            _require(device not in private)
            private[device] = str(backing)
    return private


def _check_cleanup_volume(work, device):
    # A failed tool may have left a mount underneath the private directory.
    # Check each directory before descending so cleanup never walks that volume.
    with os.scandir(work) as entries:
        for entry in entries:
            if entry.is_dir(follow_symlinks=False):
                _require(entry.stat(follow_symlinks=False).st_dev == device)
                _check_cleanup_volume(entry.path, device)


def _detach_private_images(work):
    for device, backing in _private_attachments(work).items():
        # Disk numbers are temporary. Reconfirm this exact private image
        # immediately before directing the detach to its current device.
        if _private_attachments(work).get(device) == backing:
            _image_tool('detach', device, work=work)
    _require(not _private_attachments(work))


def _check_stapled_ticket(outer):
    subprocess.run(['/usr/bin/xcrun','stapler','validate',str(outer)], stdin=subprocess.DEVNULL,
                   capture_output=True, check=True, timeout=60,
                   env={'PATH':'/usr/bin:/bin', 'LC_ALL':'C'})


def _verify_image_outer(outer, expected):
    from installer_release_description import _parse
    from installer_signing_trust import read_manifest_signing
    manifest = outer/'Contents/Resources/Installer/payload/installation-package.json'
    candidate = read_manifest_signing(_parse(package_reader._read(manifest, 4*1024*1024)))
    verify_official_artifact(expected, candidate, 'outer', outer)
    _check_stapled_ticket(outer)


def _check_image_stage(stage):
    """Check the input layout only. Official closure and signing remain separate release stages."""
    import plistlib
    from installer_finder_delivery import CARRIER, META

    outer = stage/'Install zeroOS.app'
    _require(set(stage.iterdir()) == {outer})
    installer = outer/'Contents/Resources/Installer'
    package = installer/'payload'
    carrier = installer/CARRIER/'Contents'
    _require(not os.path.lexists(carrier/'MacOS'))
    for binary in (outer/'Contents/MacOS/zeroos-installer', issuer_entry(package)):
        _require(binary.resolve(strict=True) == binary and binary.is_file() and os.access(binary, os.X_OK))
    for member in (package/'release-inventory.json', *(package/app/'Contents/Info.plist' for app in installation.APPS)):
        _require(member.resolve(strict=True) == member and member.is_file())
    releases = package/'releases'
    _require(releases.resolve(strict=True) == releases and releases.is_dir() and any(releases.iterdir()))
    manifest = package/'installation-package.json'
    info = carrier/'Info.plist'
    _require(all(path.resolve(strict=True) == path for path in (manifest, info)))
    manifest_sha = sha256(package_reader._read(manifest, 4*1024*1024)).hexdigest()
    value = plistlib.loads(package_reader._read(info, 4096), fmt=plistlib.FMT_BINARY)
    _require(value == {**META, 'CFBundleVersion':'2', 'IncomingManifestSHA256':manifest_sha})


def _publish_verified_image(candidate, output, parent_fd, work_fd, verify):
    from installer_release_image import _identity, _measure
    fd = os.open(candidate.name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=work_fd)
    with os.fdopen(fd, 'rb') as image:
        held = os.fstat(fd)
        _require(stat.S_ISREG(held.st_mode) and held.st_nlink == 1 and held.st_size > 0)

        def check_current():
            _require(os.path.samestat(output.parent.lstat(), os.fstat(parent_fd))
                     and os.path.samestat(candidate.parent.lstat(), os.fstat(work_fd))
                     and _identity(os.fstat(fd)) == _identity(held)
                     and _identity(os.stat(candidate.name, dir_fd=work_fd, follow_symlinks=False)) == _identity(held))

        check_current()
        digest = _measure(image)
        verify()
        check_current()
        image.seek(0)
        _require(_measure(image) == digest)
        os.fsync(fd)
        check_current()
        os.link(candidate.name, output.name, src_dir_fd=work_fd, dst_dir_fd=parent_fd, follow_symlinks=False)
        try:
            _require(os.path.samestat(held, os.stat(output.name,dir_fd=parent_fd,follow_symlinks=False)))
            os.fsync(parent_fd)
        except BaseException:
            # Publication is incomplete. Only remove the directory entry if
            # it still names our held image. A later publisher owns its entry.
            try:
                current = os.stat(output.name,dir_fd=parent_fd,follow_symlinks=False)
                if os.path.samestat(held, current):
                    os.unlink(output.name, dir_fd=parent_fd)
                    os.fsync(parent_fd)
            except FileNotFoundError:
                pass
            raise
        return digest


def _build_image(staging_directory, output, inventory, expected_signing, *, rehearsal):
    import installer_image_build_inventory as image_inventory
    import plistlib
    import shutil
    import tempfile
    from functools import partial

    stage = Path(staging_directory).resolve(strict=True)
    requested = Path(output)
    parent = requested.parent.resolve(strict=True)
    output = parent/requested.name
    _require(stage.is_dir() and parent.is_dir() and output.suffix == '.dmg'
             and parent != stage and stage not in parent.parents
             and output.name.endswith('.unsigned-test.dmg') == rehearsal)
    if os.path.lexists(output):
        raise FileExistsError(output)
    with ExitStack() as stack:
        parent_fd = os.open(parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        stack.callback(os.close, parent_fd)
        work = Path(tempfile.mkdtemp(prefix='.zeroos-udif-', dir=parent))
        work_fd = os.open(work, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        stack.callback(os.close, work_fd)
        attempted_image = False
        removable = True
        try:
            private_stage = work/'stage'
            image_inventory.prepare_stage(stage, private_stage, inventory)
            _check_image_stage(private_stage)
            if not rehearsal:
                _verify_image_outer(private_stage/'Install zeroOS.app', expected_signing)
            candidate = work/'candidate.dmg'
            image_tool = partial(_image_tool,work=work)
            attempted_image = True
            volume = 'Install zeroOS - unsigned test build' if rehearsal else 'Install zeroOS'
            packed = work/'packed.dmg'
            # Keep the scratch image uncompressed. Only the converted UDZO is verified or published.
            image_tool('create','-fs','APFS','-format','UDRW','-volname',volume,
                       '-srcfolder',str(private_stage),str(packed))
            image_tool('convert',str(packed),'-format','UDZO','-o',str(candidate))

            def verify():
                # attach -verify checks the private copy. hdiutil verify would stamp the held candidate.
                metadata = plistlib.loads(image_tool('imageinfo', '-plist', str(candidate)))
                _require(metadata.get('Format') == 'UDZO')
                _require(image_inventory.verify_mounted_image(candidate, work, inventory, image_tool) > 0)

            return _publish_verified_image(candidate, output, parent_fd, work_fd, verify)
        except BaseException as failure:
            if attempted_image:
                removable = False
                try:
                    _detach_private_images(work)
                except (OSError, ValueError, subprocess.SubprocessError) as error:
                    raise ValueError('The build failed. Its private attachments require reconciliation.') from error
                _check_cleanup_volume(work, os.fstat(work_fd).st_dev)
                removable = not isinstance(failure, _ImageToolStopPending)
            raise
        finally:
            if removable and os.path.samestat(work.lstat(), os.fstat(work_fd)):
                if os.path.lexists(private_stage):
                    image_inventory.remove_stage(private_stage)
                shutil.rmtree(work)


def build_unsigned_image(staging_directory, output, *, inventory, expected_signing=None):
    """Build the unsigned image of a signed and stapled stage for later release qualification."""
    from installer_public_signing import require_public_line
    if expected_signing is None:
        raise ValueError('The authenticated release signing line is required before imaging.')
    return _build_image(staging_directory, output, inventory, require_public_line(expected_signing), rehearsal=False)


def build_unsigned_test_image(staging_directory, output, *, inventory, unsigned_test_build=False):
    """Build a distinctly named rehearsal only on explicit request."""
    import sys
    if unsigned_test_build is not True:
        raise ValueError('The explicit unsigned test build marker is required.')
    print('unsigned test build', file=sys.stderr, flush=True)
    return _build_image(staging_directory, output, inventory, None, rehearsal=True)


def _main(argv=None):
    import argparse
    import signal
    import installer_image_build_inventory as image_inventory
    parser = argparse.ArgumentParser(description='Build a new verified, read-only installer disk image.')
    commands = parser.add_subparsers(dest='command', required=True)
    for name in ('build-unsigned-image','build-unsigned-test-image'):
        command = commands.add_parser(name)
        command.add_argument('staging_directory')
        command.add_argument('output')
        command.add_argument('--inventory', required=True)
        command.add_argument('--inventory-sha256', required=True)
        command.add_argument('--qualified-inventory')
        command.add_argument('--qualified-inventory-sha256')
        if name == 'build-unsigned-test-image':
            command.add_argument('--unsigned-test-build', action='store_true', required=True)
    args = parser.parse_args(argv)
    if args.command == 'build-unsigned-image':
        # The standalone CLI has no authenticated release-controller input.
        raise ValueError('The authenticated release signing line is required before imaging.')
    inventory_path = Path(args.inventory).absolute()
    stage = Path(args.staging_directory).resolve(strict=True)
    _require(stage not in inventory_path.resolve(strict=True).parents)
    qualified = None
    if args.qualified_inventory is not None:
        proof_path = Path(args.qualified_inventory).resolve(strict=True)
        _require(stage != proof_path and stage not in proof_path.parents)
        from installer_dependency_evidence import MAX_INVENTORY_BYTES
        qualified = package_reader._read(proof_path, MAX_INVENTORY_BYTES)
    _require((qualified is None) == (args.qualified_inventory_sha256 is None))
    inventory = image_inventory.load_inventory(
        package_reader._read(inventory_path, 16*1024*1024), args.inventory_sha256,
        qualified_inventory=qualified, qualified_inventory_sha256=args.qualified_inventory_sha256)

    def interrupted(signum, frame):
        raise InterruptedError('The image build was interrupted.')

    saved = {sig:signal.signal(sig, interrupted) for sig in (signal.SIGTERM,signal.SIGHUP)}
    try:
        digest = build_unsigned_test_image(args.staging_directory, args.output, inventory=inventory,
                                           unsigned_test_build=args.unsigned_test_build)
    finally:
        for sig, old in saved.items():
            signal.signal(sig, old)
    print(digest, args.output)


if __name__ == '__main__':
    _main()
