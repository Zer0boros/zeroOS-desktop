"""Build and freeze the official runtime from approved inputs in one private release folder."""
from hashlib import sha256
import errno
import json
import os
import plistlib
import re
import subprocess
from pathlib import Path
import shutil
import stat
import sys
import tempfile

import desktop_release as desktop
from installer_issuer_runtime import file_pin
from installer_owned_native_paths import RELEASE_NATIVE
from installer_owned_projection import PRE_SIGN_PIN
from installer_owned_python import FRAMEWORK
from installer_owned_sign_release import check_signed_rows, observe_signed_rows, sign_code
from installed_controller_handoff import code_directory_hash
from rollback_kit import encoded, inventory, inventory_digest


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def _clone_stage_file(source, target):
    """Clone a regular file to a new inode on the build volume. Never link or replace."""
    import ctypes
    clone = ctypes.CDLL(None, use_errno=True).fclonefileat
    clone.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    clone.restype = ctypes.c_int
    fd = os.open(source, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    try:
        require(stat.S_ISREG(os.fstat(fd).st_mode), 'Expected a regular staged file.')
        parent = os.open(os.path.dirname(target), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            if clone(fd, parent, os.fsencode(os.path.basename(target)), 0x0004):  # CLONE_ACL
                code = ctypes.get_errno()
                raise OSError(code, os.strerror(code), target)
        finally:
            os.close(parent)
    finally:
        os.close(fd)


def _copy_stage_file(source, target):
    # Keep small files on the usual path. Clone only in private build output.
    if sys.platform == 'darwin' and os.lstat(source).st_size >= 256 * 1024:
        try:
            _clone_stage_file(source, target)
            return target
        except OSError as exc:
            if exc.errno not in (errno.EXDEV, errno.ENOTSUP):
                raise
    return shutil.copy2(source, target)


def copy_stage_tree(source, target):
    """Stage a fresh private copy. Callers still verify every output inventory."""
    return shutil.copytree(source, target, symlinks=True, copy_function=_copy_stage_file)


RECALL_MODEL_FIRST_RELEASE = 69205


def recall_model_inventory(source):
    """Use the same model pins as the supervisor that verifies the installed release."""
    reference = json.loads((source/'server/semanticModelReference.json').read_bytes())
    model_id = reference['modelId'].rpartition('/')[2]
    revision = reference['revision']
    files = reference['files']
    require(re.fullmatch(r'[a-zA-Z0-9_-]+', model_id) and re.fullmatch(r'[0-9a-f]{40}', revision)
            and len(files) == 9, 'The Recall model inventory pins are invalid.')
    root = Path('models/recall')/(model_id+'-'+revision)
    rows = []
    directories = set()
    for name, pin in files.items():
        require(re.fullmatch(r'[a-zA-Z0-9._/-]+', name)
                and all(part not in ('', '.', '..') for part in name.split('/'))
                and re.fullmatch(r'[0-9a-f]{64}', pin['sha256']) and type(pin['bytes']) is int and pin['bytes'] > 0,
                'The Recall model inventory pins are invalid.')
        path = root/name
        rows.append(dict(path=path.as_posix(), type='file', mode=0o644, bytes=pin['bytes'], sha256=pin['sha256']))
        directories.update(parent.as_posix() for parent in path.parents if parent != Path('.'))
    rows.extend(dict(path=directory, type='directory', mode=0o755, bytes=0) for directory in directories)
    return sorted(rows, key=lambda row:row['path'])


def verify_recall_model(source, rows, build_version):
    if int(build_version) < RECALL_MODEL_FIRST_RELEASE:
        return
    model_rows = [row for row in rows if row['path'].partition('/')[0].casefold() == 'models']
    require(model_rows == recall_model_inventory(source), 'The pinned Recall model inventory differs.')


def copy_recall_model(source, qualified, runtime, build_version):
    if int(build_version) < RECALL_MODEL_FIRST_RELEASE:
        return
    model_tree = runtime/'models'
    for row in recall_model_inventory(source):
        path = runtime/row['path']
        if row['type'] == 'directory':
            path.mkdir(mode=row['mode'])
        else:
            shutil.copyfile(qualified/row['path'], path, follow_symlinks=False)
        if not path.is_symlink():
            path.chmod(row['mode'])
    actual = [{**row, 'path': 'models' if row['path'] == '.' else 'models/'+row['path']}
              for row in inventory(model_tree)]
    verify_recall_model(source, actual, build_version)


def source_inputs(release):
    inputs = release.inputs
    release.tools.check_source(inputs["sourceCheckout"], inputs["source"])
    root = release.workspace
    st = root.lstat()
    require(root.resolve(strict=True) == root and stat.S_ISDIR(st.st_mode)
            and st.st_uid == os.getuid() and stat.S_IMODE(st.st_mode) == 0o700,
            'The signing workspace must be an owned private directory.')
    paths = [root/inputs[key] for key in ('qualifiedRuntime','frontendHelper','aiRuntimeLock')]
    for path in paths:
        require(path.resolve(strict=True) == path and root in path.parents, 'Runtime input outside signing workspace.')
    qualified, frontend, lock = paths
    require(frontend == qualified/'native/frontend/zeroos-frontend' and lock.name == 'runtime-lock.json',
            'Unexpected frontend helper or AI lock location.')
    raw = read_input(qualified.parent/'release-inventory.json',16*1024*1024)
    require(len(raw) <= 16*1024*1024 and sha256(raw).hexdigest() == inputs['qualifiedInventorySha256'],
            'The qualified source inventory differs from its approval.')
    profile = {**inputs['releaseProfile'], **{k:inputs[k] for k in ('frontendDigest','frontendHelperSha256','qualifiedInventorySha256')}}
    from installer_runtime_contents import _unique_pairs
    from installer_runtime_members import release_tool_member
    from installer_dependency_evidence import dependency_path
    record = json.loads(raw, object_pairs_hook=_unique_pairs)
    require(type(record) is dict and set(record) == {'schema','files','digest'}
            and type(record['schema']) is int and record['schema'] == 1 and type(record['files']) is list,
            'The pre-sign source requires a plain release inventory.')
    approved_rows = record['files']
    verify_recall_model(Path(inputs['sourceCheckout']), approved_rows, profile['buildVersion'])
    rows = inventory(qualified)
    require(rows == approved_rows and record['digest'] == inventory_digest(rows) == inventory_digest(approved_rows),
            'The complete qualification tree differs from the approved rows.')
    # A prior dependency approval can include local development paths.
    for row in rows:
        desktop.reject_build_debris(row['path'])
    require(not any(dependency_path(row['path']) and release_tool_member(row['path']) for row in rows),
            'The qualified source contains an excluded dependency member.')
    source = Path(inputs['sourceCheckout'])
    observer = '.zeroos-runtime/coding-recovery-observer-' + desktop.sha(source/'server/native/coding-check-helper.c')
    require(any(row['path'] == observer and row['type'] == 'file' and row['mode'] == 0o700 for row in rows),
            'The qualified recovery observer must be a regular file with mode 0700 at its source-derived path.')
    require(inventory_digest(inventory(qualified/'runtime/python')) == PRE_SIGN_PIN,
            'The approved Python subtree is not the selected pre-sign projection.')
    prefix = Path('runtime/python')/FRAMEWORK
    profile['ownedPython'] = dict(version='3.12.14',team=inputs['expected'].team,
                                  native={n:file_pin(qualified/prefix/n)[0] for n in RELEASE_NATIVE},
                                  launcherSha256=file_pin(qualified/'runtime/python/bin/zeroos-python')[0])
    desktop.verify_qualified(qualified,profile=profile)
    load_roles(release,dependency_rows(rows))
    from installer_release_native import check_personal_suppliers
    hashes = desktop.verify_product_source(source,profile)
    check_personal_suppliers(source,hashes,profile,approved_rows)
    require(file_pin(lock)[0] == inputs['aiRuntimeLockSha256'], 'AI build lock differs from approval.')
    return qualified,lock,profile,approved_rows


def sign_runtime_leaf(tools, path, inputs, *, entitlements=None):
    from installer_signing_trust import _TEAM, _matches
    team = inputs['expected'].team
    require(_matches(_TEAM,team),'Invalid native leaf signing team.')
    if entitlements is None:
        sign_code(path,inputs['certificate'])
    else:
        with tempfile.TemporaryDirectory(dir=path.parent) as temp:
            policy=Path(temp)/'node-entitlements.plist'
            policy.write_bytes(plistlib.dumps(entitlements))
            tools._run('/usr/bin/codesign','--force','--timestamp','--options','runtime','--sign',inputs['certificate'],
                       '--entitlements',str(policy),str(path))
    requirement = ('anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and '
                   'certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = "'+team+'"')
    tools._run('/usr/bin/codesign','--verify','--strict','--architecture','arm64','-R='+requirement,str(path))
    display=subprocess.run(['/usr/bin/codesign','--display','--verbose=4','--architecture','arm64',str(path)],
                           check=True,capture_output=True,timeout=30,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
    flags=re.findall(rb'(?m)^CodeDirectory .*?flags=0x([0-9a-fA-F]+)',display.stderr)
    require(len(flags)==1 and int(flags[0],16) & 0x10000 and re.search(rb'(?m)^Timestamp=.+$',display.stderr),
            'Native leaf lacks the required hardened runtime or signing timestamp.')
    reported=tools._run('/usr/bin/codesign','--display','--entitlements','-','--xml',str(path))
    require((plistlib.loads(reported) if reported else {}) == (entitlements or {}),'Unexpected native runtime leaf entitlements.')
    from installer_release_native import native_pin
    return dict(sha256=native_pin(path)[0],cdhash=code_directory_hash(path),team=team)


def signed_compiled_helpers(release,out):
    runtime = out/'.zeroos-runtime'
    runtime.mkdir()
    compiled, observations = {}, {}
    for key,compile_leaf in [('buildGate',desktop.compile_build_gate),('volumeIdentity',desktop.compile_volume_identity)]:
        row = compile_leaf(Path(release.inputs['sourceCheckout']),runtime)
        path = out/row['path']
        observation = release.tools.sign_runtime_leaf(path,release.inputs)
        require(file_pin(path)[0] == observation['sha256'],'Signed helper changed before recording.')
        compiled[key] = {**row,'sha256':observation['sha256']}
        observations[key] = {**observation,'preSHA256':row['sha256']}
    return compiled,observations


def ai_signing_plan(lock_path, pin, copy_to=None):
    import installer_runtime_assembly as assembly
    from contextlib import ExitStack
    lock_path = Path(lock_path)
    device = (copy_to or lock_path.parent).stat().st_dev
    with ExitStack() as stack:
        inputs = stack.enter_context(assembly._directory(None,str(lock_path.parent),device))
        lock = assembly._build_lock(inputs,device,pin)
        source = stack.enter_context(assembly._directory(inputs,'runtime',device))
        target = stack.enter_context(assembly._directory(None,str(copy_to),device)) if copy_to is not None else None
        rows, natives = assembly._scan_tree(source,device,target,normalize=True)
        _,clean = assembly._unsigned_descriptor(lock,rows)
        assembly._verify_build_inputs(inputs,device,lock,clean,rows)
    return rows,natives,clean


def signed_ai_tree(release, lock_path, out):
    import installer_runtime_assembly as assembly
    from installer_runtime_contents import decode_descriptor
    stage = out/'ai-runtime'
    stage.mkdir(mode=0o700)
    rows,natives,clean = ai_signing_plan(lock_path,release.inputs['aiRuntimeLockSha256'],stage)
    # Sign a private copy and restore the normalized mode before measuring; never change input files.
    observations = {}
    interpreter = assembly._resolve_alias(clean['interpreter'],{r['path']:r for r in rows})
    # Seal libraries and extension modules before the selected interpreter.
    for native in sorted(natives,key=lambda item:(item['path']==interpreter,item['path'])):
        relative = native['path']
        path = stage/relative
        mode = stat.S_IMODE(path.stat().st_mode)
        with tempfile.TemporaryDirectory(dir=out) as work:
            copy = Path(work)/path.name
            shutil.copyfile(path,copy)
            require(file_pin(copy)[0] == native['sha256'],'AI leaf changed before signing.')
            copy.chmod(0o700)
            observation = release.tools.sign_runtime_leaf(copy,release.inputs)
            copy.chmod(mode)
            parent = path.parent
            parent.chmod(0o755)
            try:
                os.replace(copy,path)
            finally:
                parent.chmod(0o555)
        observations[relative] = {**observation,'preSHA256':native['sha256']}
    final = inventory(stage)
    by_path = {r['path']:r for r in final}
    require(by_path.keys() == {r['path'] for r in rows},'AI runtime membership changed during signing.')
    for row in rows:
        path = row['path']
        updated = by_path[path]
        expected = row
        if path in observations:
            expected = {**row,'sha256':observations[path]['sha256'],'bytes':updated['bytes']}
        require(updated == expected,'An AI runtime row changed outside the signing plan.')
    descriptor = {**clean,'installedDigest':inventory_digest(final),
                  'bytes':sum(r['bytes'] for r in final if r['type']=='file')}
    decode_descriptor(encoded(descriptor),final)
    return descriptor,observations


def runtime_leaves(release,out,admitted):
    from installer_release_native import sign_qualified
    qualified, ai_lock, _, approved = admitted
    python = observe_signed_rows(qualified,out,release.inputs['signing'])
    compiled,helpers = signed_compiled_helpers(release,out)
    ai, ai_members = signed_ai_tree(release,ai_lock,out)
    return dict(python=python,compiled=compiled,helpers=helpers,ai=ai,aiMembers=ai_members,
                native=sign_qualified(release,qualified,approved,out))


def stage_evidence(release, previous):
    """Use only the completed stage 2 event in this journal, including on resume."""
    _, body, state = release.journal._loaded()
    from installer_release_command import measure
    require(state['completed']==2 and previous.parent == release.workspace and previous.name == 'stage-2-leaves',
            'Stage 3 needs the recorded stage 2 output.')
    event = body['events'][-1]
    require(event[:2]==['complete',2] and event[3]==state['output']==measure(previous), 'The native leaf stage is incomplete.')
    path = previous.with_name(previous.name+'.evidence.json')
    raw = read_input(path,4*1024*1024)
    require(sha256(raw).hexdigest()==event[4], 'Stage 2 signing evidence changed.')
    result=json.loads(raw)
    require(result['stage']==2 and result['name']=='leaves', 'Unexpected signing evidence.')
    return result['runtimeLeaves']


def project_qualified(release, previous, work, receipt):
    """Overlay only the observed signed Python onto a private copy of the complete verified input."""
    qualified, _, profile, approved_rows = source_inputs(release)
    rolled = work/'qualified'
    shutil.copytree(qualified,rolled,symlinks=True,ignore=lambda src, names:
                    ['python'] if Path(src)==qualified/'runtime' else [])
    shutil.copytree(previous/'runtime/python',rolled/'runtime/python',symlinks=True)
    observed = observe_signed_rows(qualified,rolled,release.inputs['signing'])
    require(observed==receipt['python'],'Signed member, team, CDHash or seal differs from the stage-2 receipt.')
    rows = inventory(rolled)
    check_signed_rows(approved_rows,rows,observed['members'],release.inputs['expected'].team,observed['generated'])
    return rolled,rows,{**profile,'ownedPython':observed['binding']}


def freeze(release, previous, out):
    from installer_runtime_contents import DESCRIPTOR, verified_descriptor
    receipt = stage_evidence(release,previous)
    with tempfile.TemporaryDirectory(dir=release.workspace,prefix='.runtime-freeze-') as scratch:
        work=Path(scratch)
        qualified,rows,profile=project_qualified(release,previous,work,receipt)
        from installer_release_native import overlay, digest, verify_native_closure
        source=Path(release.inputs['sourceCheckout'])
        initial=release.workspace/release.inputs['qualifiedRuntime']
        original=read_input(initial.parent/'release-inventory.json',16*1024*1024)
        require(digest(original)==release.inputs['qualifiedInventorySha256'],'Native projection input changed.')
        rows,slots=overlay(release,initial,qualified,json.loads(original)['files'],previous,receipt['native'])
        personal_pins=desktop.personal_inventory_pins(profile,rows)
        for name,expected in (personal_pins or {}).items():
            record=receipt['native'].get('.zeroos-runtime/'+name,{})
            require(record.get('sha256')==expected,'Personal executable lacks its signed stage 2 receipt.')
        original_profile=dict(profile)
        product=desktop.verify_product_source(source,original_profile)
        require(all(name in product for name in slots),'Generated template missing from Git product source.')
        product.update({name:digest(data) for name,data in slots.items()})
        profile.update(productInventorySha256=desktop.source_inventory_digest(product),
                       frontendHelperSha256=receipt['native']['native/frontend/zeroos-frontend']['sha256'])
        record=release.tools.check_dependencies(release,qualified,rows,receipt['python'],work)
        (work/'release-inventory.json').write_bytes(record)
        profile['qualifiedInventorySha256']=sha256(record).hexdigest()
        desktop.verify_qualified(qualified,profile=profile,final_rows=rows)
        out.mkdir(mode=0o700)
        runtime=out/'releases'/profile['releaseID']
        p3=qualified/'.zeroos-runtime' if desktop.p3_package_selected(profile) else None
        caddy=qualified/'.zeroos-runtime/personal-caddy' if p3 is not None else None
        binding=desktop.assemble_release(Path(release.inputs['sourceCheckout']),qualified,qualified/'frontend',runtime,
                                         profile['releaseID'],profile=profile,p3_artifacts=p3,personal_caddy=caddy,
                                         prepared_helpers=(previous/'.zeroos-runtime',receipt['compiled']),final_rows=rows,
                                         generated=(original_profile,slots))
        copy_recall_model(Path(release.inputs['sourceCheckout']), qualified, runtime, profile['buildVersion'])
        shutil.copytree(previous/'ai-runtime',runtime/'ai-runtime',symlinks=True)
        descriptor=encoded(receipt['ai'])
        (runtime/DESCRIPTOR).write_bytes(descriptor)
        proof=out/'release-inventory.json'
        measured=desktop.write_release_inventory(runtime,proof)
        verify_native_closure(runtime,measured['files'],receipt)
        verified_descriptor(descriptor,measured['files'])
        desktop.verify_release(runtime,proof,profile=profile)
        (out/'runtime-binding.json').write_bytes(encoded(binding))
        (out/'release-profile.json').write_bytes(encoded(profile))
        return dict(runtimeInventorySha256=file_pin(proof)[0],installedDigest=receipt['ai']['installedDigest'],
                    qualifiedInventorySha256=profile['qualifiedInventorySha256'])


def _binding_from_inventory(binding,profile,rows,qualified_pin):
    """Check fields the pair producer copies verbatim against stage 3's authenticated inventory."""
    pins={row['path']:row['sha256'] for row in rows if row['type']=='file'}
    observer_source=pins['server/native/coding-check-helper.c']
    require(binding['releaseID']==profile['releaseID'] and binding['releaseProfile']==profile
            and binding['frontendDigest']==profile['frontendDigest']
            and binding['backendManifestSha256']==pins['backend-release.json']
            and binding['helperSha256']==pins['native/frontend/zeroos-frontend']
            and binding['observerSha256']==pins['.zeroos-runtime/coding-recovery-observer-'+observer_source]
            and binding['qualifiedInputInventorySha256']==profile['qualifiedInventorySha256']==qualified_pin==pins['qualified-input-inventory.json'],
            'The stage 3 binding differs from the frozen runtime.')
    for key,source,prefix in [('buildGate','coding-djob-gate.c','coding-build-gate-'),
                              ('volumeIdentity','zeroos-volume-identity.c','zeroos-volume-identity-')]:
        source_pin=pins['server/native/'+source]
        name='.zeroos-runtime/'+prefix+source_pin
        require(binding[key]==dict(sourceSha256=source_pin,path=name,sha256=pins[name]),'Frozen helper binding differs.')
    product=binding['productSourceHashes']
    require(binding['productSourceCommit']==profile['productCommit'] and binding['productSourceTree']==profile['productTree']
            and desktop.source_inventory_digest(product)==profile['productInventorySha256']
            and all(name in pins and pins[name]==pin for hashes in (product,binding['sourceHashes']) for name,pin in hashes.items()),
            'The frozen product source binding differs.')


def seal_apps(release,previous,out):
    from installer_release_command import measure,_recorded_inputs
    from installer_signing_trust import parse_build_version
    from restore_promotion import rename_excl
    inputs=release.inputs
    _,body,state=release.journal._loaded()
    require(state['completed']==3 and previous==release.workspace/'stage-3-runtime' and out==release.workspace/'stage-4-apps',
            'Stage 4 requires the completed stage 3 runtime.')
    events={e[1]:e for e in body['events'] if e[0]=='complete'}
    stage_rows=inventory(previous)
    require(events[1][3]==sha256(_recorded_inputs(inputs)).hexdigest() and events[3][3]==state['output']==inventory_digest(stage_rows),
            'Stage 4 inputs changed after journal completion.')
    metadata={row['path']:row['sha256'] for row in stage_rows if '/' not in row['path'] and row['type']=='file'}
    def receipt(number,name):
        raw=read_input(release.workspace/('stage-%d-%s.evidence.json' % (number,name)),4*1024*1024)
        require(sha256(raw).hexdigest()==events[number][4],'The recorded stage evidence changed.')
        value=json.loads(raw)
        require(value['stage']==number and value['name']==name,'Unexpected evidence for app sealing.')
        return value
    helper=receipt(2,'leaves')['helper']
    runtime=receipt(3,'runtime')
    floor=parse_build_version(inputs['engineVersion'])
    with tempfile.TemporaryDirectory(dir=release.workspace,prefix='.seal-apps-') as scratch:
        snapshot=Path(scratch)/'frozen'
        snapshot.mkdir(mode=0o700)
        for name,limit in [('release-profile.json',32768),('release-inventory.json',16*1024*1024),('runtime-binding.json',16*1024*1024)]:
            data=read_input(previous/name,limit)
            require(sha256(data).hexdigest()==metadata.get(name),'Stage 3 metadata changed during snapshot.')
            (snapshot/name).write_bytes(data)
        # The producer makes its own verified private runtime copy. Only its three metadata inputs need a snapshot here.
        (snapshot/'releases').symlink_to(previous/'releases',target_is_directory=True)
        proof=snapshot/'release-inventory.json'
        require(measure(proof)==runtime['runtimeInventorySha256'],'Stage 3 runtime inventory differs.')
        profile_file=snapshot/'release-profile.json'
        profile_bytes=profile_file.read_bytes()
        profile_pin=sha256(profile_bytes).hexdigest()
        profile=json.loads(profile_bytes)
        require(all(profile[k]==inputs['releaseProfile'][k] for k in ('releaseID','buildVersion','productCommit','productTree')),
                'Frozen app target differs from the approved release.')
        binding=json.loads((snapshot/'runtime-binding.json').read_bytes())
        _binding_from_inventory(binding,profile,json.loads(proof.read_bytes())['files'],runtime['qualifiedInventorySha256'])
        staged=Path(scratch)/'pair'
        release.tools.check_source(inputs['sourceCheckout'],inputs['source'])
        result=release.tools.seal_frozen_release(snapshot,staged,expected=inputs['expected'],identity=inputs['certificate'],
                    helper_viewer=release.workspace/'stage-2-leaves/ZER0.app',helper_pin=helper,minimum_engine=floor,
                    **({'enrollment_profile':release.workspace.parent/'issuer.provisionprofile'}
                       if int(profile['buildVersion']) >= 69209 else {}))
        release.tools.check_source(inputs['sourceCheckout'],inputs['source'])
        raw=read_input(staged/'paired-build-manifest.json',16*1024*1024)
        manifest=json.loads(raw)
        signing=manifest['productionSigning']
        expected=dict(matchedManifestSha256=sha256(raw).hexdigest(),runtimeInventorySha256=runtime['runtimeInventorySha256'],
                      team=inputs['expected'].team,keyHelper=helper['sha256']+':'+helper['cdhash'],minimumEngine=floor)
        require(result==expected and type(result['minimumEngine']) is int
                and type(signing['minimumEngine']) is int and signing['minimumEngine']==floor
                and signing['team']==expected['team'] and signing['keyHelper']==helper
                and measure(staged/'release-inventory.json')==expected['runtimeInventorySha256']
                and manifest['releaseProfileSha256']==profile_pin==measure(profile_file)
                and all(manifest.get(k)==v for k,v in binding.items()),'Sealed app pair differs from the approved stage 4 evidence.')
        rename_excl(staged,out)
        return expected


def read_input(path, limit):
    from installer_launcher_handoff import immutable_input
    require(path.resolve(strict=True)==path,'A release input is redirected.')
    return immutable_input(path,limit=limit)


def load_roles(release, rows):
    from installer_public_provenance import read_approved_lists
    from installer_runtime_contents import decode_canonical
    root=release.workspace
    raw=read_input(root/'role-policy.json',64*1024*1024)
    require(sha256(raw).hexdigest()==release.inputs['locks']['rolePolicy'],'The dependency role approval changed.')
    policy=decode_canonical(raw,64*1024*1024)
    evidence={}
    remaining=64*1024*1024-len(raw)
    for pin in policy['inputSHA256s']:
        require(type(pin) is str and len(pin)==64 and set(pin)<=set('0123456789abcdef'),
                'Invalid role input reference.')
        data=read_input(root/'role-inputs'/(pin+'.json'),remaining)
        remaining-=len(data)
        evidence[pin]=data
    expected,metadata,*_ = read_approved_lists(raw,release.inputs['locks']['rolePolicy'],
                                               policy['imageSHA256'],evidence,inspection=True,build=True)
    require(expected == expected_members(rows),'The approved roles differ from the complete pre-sign dependency tree.')
    fields=decode_canonical(read_input(root/'role-metadata.json',64*1024*1024),64*1024*1024)
    require(type(fields) is dict and fields.keys()==metadata.keys(),'Pre-sign metadata membership changed.')
    for path,values in fields.items():
        require(type(values) is list and len(values)==7 and sha256(encoded(values)).hexdigest()==metadata[path]
                and values[3]==0 and values[5:] == [None,[]], 'Pre-sign metadata differs from approved clean fields.')
    return policy,evidence,fields


def expected_members(rows):
    return {r['path']:('link' if r['type']=='symlink' else r['type'],r['mode'],r.get('sha256'))
            for r in rows if r['path']!='.'}


def dependency_rows(rows):
    from installer_dependency_evidence import dependency_path
    return [r for r in rows if r['path']=='.' or dependency_path(r['path'])]


def verify_projected_metadata(path, kind, original, actual):
    approved = original.copy()
    # Native image readback normalizes group and can generate root or symlink times.
    approved[2] = actual[2]
    if path == '.' or kind == 'link':
        approved[4] = actual[4]
    require(actual == approved, 'Dependency image metadata exceeds the approved projection.')


def check_dependencies(release, qualified, all_rows, observed, work):
    """Pack the signed dependency subtrees once and check the first read-only mount, without a content scan.

    205 X22 (Owner L226): the exact members, sizes, approved metadata projection and the absence of flags,
    ACLs and extended attributes are checked. The returned plain inventory is the qualified dependency record.
    """
    from installer_release_image import inspect_final_members
    from installer_checkpoint_walk import _Native
    approved_root = release.workspace / release.inputs['qualifiedRuntime']
    original_raw = read_input(approved_root.parent / 'release-inventory.json', 16 * 1024 * 1024)
    require(sha256(original_raw).hexdigest() == release.inputs['qualifiedInventorySha256'],
            'The original role projection inventory differs from its approval.')
    before = dependency_rows(json.loads(original_raw)['files'])
    rows=dependency_rows(all_rows)
    final=expected_members(rows)
    generated={r['path']:r for r in observed['generated']}
    _,_,original=load_roles(release,before)
    payload=work/'dependency-payload'
    payload.mkdir(mode=0o755)
    for name in ('runtime','node_modules'):
        shutil.copytree(qualified/name,payload/name,symlinks=True)
    payload.chmod(0o755)
    require(inventory(payload)==rows,'The signed dependency input differs from stage 3.')
    # Preserve the approved times for regular files and directories during staging.
    for path, meta in original.items():
        member=payload/path
        os.utime(member,ns=(meta[4],meta[4]),follow_symlinks=False)
    image=work/'signed-dependencies.dmg'
    packed = work/'packed-dependencies.dmg'
    release.tools._run('/usr/bin/hdiutil','create','-fs','APFS','-format','UDZO','-volname','zeroOS dependencies',
                       '-srcfolder',str(payload),str(packed))
    # Repack the logical disk before hashing and checking the entire container.
    release.tools._run('/usr/bin/hdiutil','convert',str(packed),'-format','UDZO','-o',str(image))
    from installer_release_command import measure
    pin=measure(image)
    native=_Native()
    def observe(path,fd,info):
        actual=native.metadata(fd,info)
        if path in generated:
            rule=generated[path]
            require(actual[0]==rule['mode'] and actual[1]==os.getuid() and actual[3]==0 and actual[5:]==[None,[]],
                    'Unapproved metadata on the generated seal.')
        else:
            verify_projected_metadata(path, 'directory' if path == '.' else final[path][0], original[path], actual)
    inspect_final_members(image,pin,work,final,None,build_sizes={r['path']:r['bytes'] for r in rows},build_observer=observe)
    # This record lives with the stage output; package assembly selects only release payload members.
    return desktop.release_inventory_bytes(rows)
