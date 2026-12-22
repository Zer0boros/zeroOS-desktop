"""Prepare the S9 input document using the seventeen fields supplied by independent review."""
import argparse
import hashlib
import json
import os
import re
import stat
from pathlib import Path
import sys
import tempfile
import uuid

if __name__ == '__main__' and sys.flags.isolated:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from installer_release_command import RUNTIME_PINS, S4_FIELDS, load_inputs

# 205 X32: helperRelease (key helper mode 'first' or 'frozen' with its two prior-release digests) is reviewed too.
APPROVED_FIELDS = S4_FIELDS | RUNTIME_PINS | {'outerRolePolicySha256','imageRolePolicySha256','helperRelease'}
from installer_signing_journal import _LOCKS as LOCKS
from rollback_kit import encoded, qualify_link


def unique_fields(pairs):
    values = dict(pairs)
    if len(values) != len(pairs):
        raise ValueError('Duplicate release input field.')
    return values


def prepare(template, approval):
    if len(approval) > 4096:
        raise ValueError('Release approval exceeds 4096 bytes.')
    fields = json.loads(approval, object_pairs_hook=unique_fields)
    if type(fields) is not dict or fields.keys() != set(LOCKS) | APPROVED_FIELDS | {'source', 'imageInventorySha256'}:
        raise ValueError('The approval must contain the source, image inventory, four locks, the helper mode and the helper and runtime pins.')
    if type(template) is not dict or fields['source'] != template.get('source'):
        raise ValueError('The release source differs from the accepted source.')
    if template.keys() & (APPROVED_FIELDS | {'locks', 'imageInventorySha256'}):
        raise ValueError('The template must leave the approval fields to the lead record.')
    raw = encoded({**template, 'locks':{key:fields[key] for key in LOCKS},
                   **{key: fields[key] for key in APPROVED_FIELDS | {'imageInventorySha256'}}})
    load_inputs(raw)
    digest = hashlib.sha256()
    with Path(template['imageInventory']).open('rb') as handle:
        for block in iter(lambda: handle.read(1024*1024), b''):
            digest.update(block)
    if digest.hexdigest() != fields['imageInventorySha256']:
        raise ValueError('The image inventory differs from the accepted digest.')
    return raw


# 205 X6 and N-SIGN-ROLE-2: only outputs owned by the selected producers
# may change digest. These paths are relative to the outer installer app.
OUTER_APP = 'Install zeroOS.app/'
INSTALLER = 'Contents/Resources/Installer/'
PAYLOAD = INSTALLER+'payload/'


def signing_role_paths(scope, release_id, qualified_runtime=None, source_checkout=None, ai_lock=None):
    from installer_finder_delivery import CARRIER
    from installer_issuer_runtime import ISSUER_APP, ISSUER_EXECUTABLE, ISSUER_RUNTIME
    from installer_official_helper_pin import COMPONENT_RESOURCE
    from installer_owned_native_paths import ISSUER_LOAD_ORDER
    from installer_owned_sign_release import python_signing_paths, seal_roles
    from installer_release_description import DESCRIPTION_MEMBER
    from installer_runtime_contents import DESCRIPTOR
    from installer_runtime_members import NODE_PACKAGING_SLOTS
    from key_helper_pin import HELPER_RELATIVE
    from personal_preview import ACCESS_MARKER
    from self_fix_source import BUNDLE

    runtime = PAYLOAD+'releases/'+release_id+'/'
    issuer = PAYLOAD+ISSUER_APP+'/'
    viewer = PAYLOAD+'ZER0.app/'
    controller = PAYLOAD+'zeroOS.app/'
    carrier = INSTALLER+CARRIER+'/'
    code = {
        'Contents/MacOS/zeroos-installer', viewer+'Contents/MacOS/ZER0',
        controller+'Contents/MacOS/zeroOS', viewer+str(HELPER_RELATIVE),
        issuer+str(ISSUER_EXECUTABLE),
    }
    code.update(issuer+str(ISSUER_RUNTIME/name) for name in ISSUER_LOAD_ORDER)
    code.update(runtime+name for name in python_signing_paths().values())
    if qualified_runtime is not None:
        from installer_release_native import native_plan
        code.update(runtime+name for name in native_plan(*qualified_runtime))
    if source_checkout is not None:
        from desktop_release import COMPILED_RUNTIME_HELPERS, compiled_helper_input
        code.update(runtime+compiled_helper_input(source_checkout,key)[1] for key in COMPILED_RUNTIME_HELPERS)
    if ai_lock is not None:
        from installer_release_freeze import ai_signing_plan
        _, leaves, _ = ai_signing_plan(*ai_lock)
        code.update(runtime+'ai-runtime/'+row['path'] for row in leaves)

    seal = 'Contents/_CodeSignature/'
    metadata = {bundle+seal+'CodeResources' for bundle in ('', viewer, controller, issuer)}
    metadata.update(runtime+path for path, kind in seal_roles().items() if kind != 'directory')
    metadata.update(carrier+seal+name for name in ('CodeDirectory', 'CodeRequirements', 'CodeResources', 'CodeSignature'))
    if scope == 'image':
        metadata.add('Contents/CodeResources')

    generated = {
        carrier+'Contents/Info.plist', PAYLOAD+'installation-package.json',
        PAYLOAD+'release-inventory.json', viewer+'Contents/Resources/'+COMPONENT_RESOURCE,
        controller+'Contents/Resources/zeroos-controller.json', controller+'Contents/Resources/zeroos-cutover.json',
        issuer+'Contents/Resources/'+DESCRIPTION_MEMBER,
    }
    generated.update(runtime+path for path in (
        DESCRIPTOR, ACCESS_MARKER, BUNDLE, 'frontend-service.json', 'backend-release.json',
        'product-source-inventory.json', 'qualified-input-inventory.json',
        'scripts/release-profiles/'+release_id+'.json', *NODE_PACKAGING_SLOTS,
    ))
    # Stage 4 signs this precise helper, then records its signed executable digest
    # inside the controller seal. Its Info.plist and profile stay byte-pinned.
    from installer_release_enrollment_reader import APP, EXECUTABLE
    release_build = re.fullmatch(r'[A-Za-z0-9_-]+-([1-9][0-9]{0,11})', release_id)
    if release_build and len(release_id) <= 80 and int(release_build[1]) >= 69209:
        helper = controller+'Contents/Helpers/'+APP+'/'
        code.add(helper+'Contents/MacOS/'+EXECUTABLE)
        metadata.add(helper+seal+'CodeResources')
        generated.add(controller+'Contents/Resources/enrollment-reader.sha256')
    prefix = OUTER_APP if scope == 'image' else ''
    return {prefix+name:role for role, names in (
        ('signed-code',code), ('apple-signing-metadata',metadata), ('generated-release-data',generated),
    ) for name in names}


def fixed_role(name):
    if '/runtime/' in name or '/node_modules/' in name:
        return 'locked-dependency'
    return 'product-source'


def image_role(name, release_id):
    """Classify one path using the fixed layout and the signer plans known without a qualified tree."""
    scope = 'image' if name.startswith(OUTER_APP) else 'outer'
    return signing_role_paths(scope,release_id).get(name,fixed_role(name))


def role_policy(workspace, scope, tree, rows, category, image_sha256, release_id, *,
                qualified_runtime=None, source_checkout=None, ai_lock=None):
    """Write <scope->role-policy.json, its metadata and role inputs; return the policy SHA-256.

    image_sha256 names the reference image the rows were measured from.
    scope '' is the pre-sign dependency tree: its metadata is the intended clean release mount.
    Other scopes record observed metadata. A None category uses the scope's exact output roles.
    Supply rows from rollback_kit.inventory, filtered by dependency_rows for the dependency policy.
    Production outer and image policies supply the admitted (qualified root, rows), source checkout,
    and (AI lock path, approved SHA-256) used by stage 2. Without all three a signer's outputs would be
    fixed bytes and stage 7 would refuse them. The outer policy is measured before the staple.
    """
    if category is None and scope in ('outer', 'image'):
        if any(value is None for value in (qualified_runtime, source_checkout, ai_lock)):
            raise ValueError('Outer and image role policies need all three signer plans: the admitted qualified '
                             'tree and rows, the exact source checkout and the pinned AI lock.')
        if scope == 'outer' and any(row['path'] == 'Contents/CodeResources' for row in rows):
            raise ValueError('Measure the outer role policy before stapling: the tree holds the stapler ticket.')
    from installer_checkpoint_walk import _DARWIN_SYMLINK, _Native
    workspace, tree = Path(workspace), Path(tree).resolve(strict=True)
    meta, mounted = {}, []
    native = _Native() if scope else None
    for row in rows:
        path = row['path']
        member = tree/path
        info = member.lstat()
        is_link = stat.S_ISLNK(info.st_mode)
        if is_link != (row['type'] == 'symlink'):
            raise ValueError('A role-policy member changed kind.')
        if is_link:
            target = os.readlink(member)
            raw = os.fsencode(target)
            if (row.get('target') != target or row.get('sha256') != hashlib.sha256(raw).hexdigest()
                    or row['mode'] != stat.S_IMODE(info.st_mode) or row.get('bytes') != len(raw)):
                raise ValueError('A role-policy link differs from its inventory.')
            qualify_link(tree, member, target)
        if native is not None:
            flags = _DARWIN_SYMLINK if is_link else os.O_NOFOLLOW
            fd = os.open(member, os.O_RDONLY | os.O_NONBLOCK | flags)
            try:
                if not os.path.samestat(info, os.fstat(fd)):
                    raise ValueError('A role-policy member changed while preparing metadata.')
                meta[path] = native.metadata(fd, info)
            finally:
                os.close(fd)
        else:
            meta[path] = [row['mode'], info.st_uid, info.st_gid, 0, info.st_mtime_ns, None, []]
        if path != '.':
            kind = {'directory':'directory', 'file':'binary', 'symlink':'link'}[row['type']]
            mounted.append(dict(path=path, type=kind, mode=row['mode'], sha256=row.get('sha256'),
                                metadataSHA256=hashlib.sha256(encoded(meta[path])).hexdigest()))
    if any(value is not None for value in (qualified_runtime, source_checkout, ai_lock)):
        if category is not None or scope not in ('outer', 'image'):
            raise ValueError('Signing plans apply only to outer and image release roles.')
    roles = signing_role_paths(scope,release_id,qualified_runtime,source_checkout,ai_lock) if category is None else {}
    groups = {}
    for entry in mounted:
        path = entry['path']
        role = category or (roles.get(path) if entry['type'] == 'binary' else None) or fixed_role(path)
        groups.setdefault(role, []).append(entry)
    pins = []
    for role, entries in groups.items():
        group = encoded(dict(version=1, kind=role, mounted=entries, nested=[]))
        pins.append(hashlib.sha256(group).hexdigest())
        _write_new(workspace/'role-inputs'/(pins[-1]+'.json'), group, content_addressed=True)
    raw = encoded(dict(version=3, imageSHA256=image_sha256,
                       inputSHA256s=sorted(pins), rootMetadataSHA256=hashlib.sha256(encoded(meta['.'])).hexdigest(),
                       identityPins=[]))
    prefix = scope+'-' if scope else ''
    _write_new(workspace/(prefix+'role-policy.json'), raw)
    _write_new(workspace/(prefix+'role-metadata.json'), encoded(meta))
    return hashlib.sha256(raw).hexdigest()


def _write_new(path, raw, content_addressed=False):
    """Never overwrite a produced input. A content-addressed role input may already hold the same bytes."""
    if content_addressed and path.is_file() and not path.is_symlink() and path.read_bytes() == raw:
        return
    with path.open('xb') as stream:
        stream.write(raw)


RELEASE_LOCK_FILES = {'productLock': 'package-lock.json', 'toolchain': 'runtime-manifest.json'}


def release_locks(checkout):
    """205 X6: productLock and toolchain are the SHA-256 of the committed lock files of the release source."""
    locks = {}
    for key, name in RELEASE_LOCK_FILES.items():
        path = Path(checkout)/name
        if path.is_symlink():
            raise ValueError('The release lock file %s must be a regular file.' % name)
        locks[key] = hashlib.sha256(path.read_bytes()).hexdigest()
    return locks


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('approval', type=Path)
    parser.add_argument('template', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    with args.approval.open('rb') as handle:
        approval = handle.read(4097)
    template = json.loads(args.template.read_bytes(), object_pairs_hook=unique_fields)
    raw = prepare(template, approval)
    from installer_release_issuer import PROFILE_NAME, checked_profile
    checked_profile(Path.home()/'zeroOS-release'/PROFILE_NAME, load_inputs(raw)['expected'])
    publish(args.output, raw)


def publish(output, raw):
    with tempfile.NamedTemporaryFile(dir=output.parent) as temp:
        temp.write(raw)
        temp.flush()
        os.fsync(temp.fileno())
        os.link(temp.name, output)



def prepare_plan(argv):
    from installer_s4_emitter import FIELDS, encoded
    parser = argparse.ArgumentParser(description='Prepare s4-plan.json for independent review before the sitting.')
    parser.add_argument('template', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args(argv)
    with args.template.open('rb') as stream:
        raw = stream.read(65537)
    if len(raw) > 65536:
        raise ValueError('The helper plan exceeds its size limit.')
    fields = json.loads(raw, object_pairs_hook=unique_fields)
    if type(fields) is not dict or fields.keys() != FIELDS - {'attempt'}:
        raise ValueError('The helper plan template must provide every field except the attempt.')
    plan = encoded({**fields, 'attempt': str(uuid.uuid4())})
    if len(plan) > 65536:
        raise ValueError('The helper plan exceeds its size limit.')
    publish(args.output, plan)
    return hashlib.sha256(plan).hexdigest()


if __name__ == '__main__':
    if sys.argv[1:2] == ['--prepare-s4-plan']:
        print(prepare_plan(sys.argv[2:]))
    else:
        main()
