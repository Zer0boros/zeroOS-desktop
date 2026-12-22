"""Owner signing-session step. Assemble and publish the exact verified 204 Python input."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from installer_owned_native_paths import RELEASE_NATIVE, ISSUER_LOAD_ORDER
from installer_owned_projection import prepare, publish
from installer_owned_python import FRAMEWORK
from installer_issuer_runtime import real_directory
from installer_owned_signed_python import measure_signed_python
from installer_public_signing import public_signing_line

def sign_code(path, certificate):
    subprocess.run(['/usr/bin/codesign','--force','--sign',certificate,'--timestamp','--options',
                    'runtime',str(path)],stdin=subprocess.DEVNULL,check=True,timeout=1800)


def python_signing_paths():
    prefix = Path('runtime/python')/FRAMEWORK
    return {name:(prefix/name).as_posix() for name in RELEASE_NATIVE}


def sign(seed, output, signing, certificate):
    public_signing_line(signing)
    if type(certificate) is not str or not re.fullmatch('[a-fA-F0-9]{40}',certificate):
        raise ValueError('The Owner signing session requires the Developer ID certificate fingerprint.')
    output = Path(output).absolute()
    parent = real_directory(output.parent)
    if output.name!='python' or parent.name!='runtime' or os.path.lexists(output):
        raise ValueError('Choose a fresh runtime/python output.')
    with tempfile.TemporaryDirectory(dir=parent) as work:
        staging = Path(work)
        target = staging/'runtime/python'
        target.parent.mkdir()
        prepare(seed,target)
        version = target/FRAMEWORK
        plan = python_signing_paths()
        order = list(ISSUER_LOAD_ORDER)+[name for name in plan if name not in ISSUER_LOAD_ORDER]
        for name in order:
            leaf = staging/plan[name]
            # The issuer copies this dylib without the surrounding framework. Sign
            # the very same file as standalone code in both release layouts.
            if name == 'Python':
                standalone = staging/'Python'
                leaf.rename(standalone)
                sign_code(standalone, certificate)
                standalone.rename(leaf)
            elif name == 'Resources/Python.app/Contents/MacOS/Python':
                sign_code(version/'Resources/Python.app', certificate)
            else:
                sign_code(leaf, certificate)
        binding=measure_signed_python(staging,signing)
        publish(target,output)
        return binding


def seal_roles():
    directory = (Path('runtime/python')/FRAMEWORK/'Resources/Python.app/Contents/_CodeSignature').as_posix()
    return {directory:'directory',directory+'/CodeResources':'text'}


def check_signed_rows(original, final, members, team, generated):
    """Compare every qualified row. Only verified, plan-bound signing outputs may differ."""
    from installer_signing_trust import _TEAM, _matches
    signing_paths = set(python_signing_paths().values())
    seal, resource = seal_roles()
    def index(rows):
        result = {row['path']: row for row in rows}
        if len(result) != len(rows):
            raise ValueError('Duplicate dependency row.')
        return result
    old, new, seals = index(original), index(final), index(generated)
    if (not _matches(_TEAM, team) or set(members) != signing_paths or not signing_paths <= old.keys()
            or seals.keys() != seal_roles().keys() or old.keys() & seals.keys()
            or new.keys() != old.keys() | seals.keys()):
        raise ValueError('The signed dependency member set differs from the plan.')
    if (seals[seal]['type'] != 'directory' or seals[resource]['type'] != 'file'
            or any(new[path] != row or row['mode'] & 0o022 for path,row in seals.items())):
        raise ValueError('The generated nested app seal differs from its verified bytes.')
    for path, row in old.items():
        expected = row
        if path in signing_paths:
            observed = members[path]
            if (set(observed) != {'preSHA256','postSHA256','bytes','cdhash','team'} or row['type'] != 'file'
                    or observed['preSHA256'] != row['sha256'] or observed['team'] != team
                    or type(observed['bytes']) is not int or observed['bytes'] <= 0
                    or not isinstance(observed['cdhash'],str) or not re.fullmatch('[a-f0-9]{40}',observed['cdhash'])
                    or not isinstance(observed['postSHA256'],str) or not re.fullmatch('[a-f0-9]{64}',observed['postSHA256'])):
                raise ValueError('The native signing receipt differs from the approved dependency.')
            expected = {**row,'bytes':observed['bytes'],'sha256':observed['postSHA256']}
        if new[path] != expected:
            raise ValueError('A final dependency row differs from its approved transformation.')


def observe_signed_rows(qualified, staged, signing):
    """Observe the verified signed bytes and the independently selected unsigned projection."""
    from installed_controller_handoff import code_directory_hash
    from installer_issuer_runtime import file_pin
    from rollback_kit import inventory
    binding = measure_signed_python(staged, signing)
    members = {}
    for relative, path in python_signing_paths().items():
        original, _ = file_pin(qualified/path)
        final, size = file_pin(staged/path)
        if binding['native'][relative] != final:
            raise ValueError('The signed Python input changed before recording.')
        members[path] = dict(preSHA256=original,postSHA256=final,bytes=size,
                                        cdhash=code_directory_hash(staged/path),team=binding['team'])
    relative = Path(next(iter(seal_roles())))
    generated = [{**row,'path':(relative/row['path']).as_posix()} for row in inventory(staged/relative)]
    return dict(members=members,generated=generated,binding=binding)


if __name__=='__main__':
    args=argparse.ArgumentParser(description=__doc__)
    args.add_argument('--seed',type=Path,required=True)
    args.add_argument('--output',type=Path,required=True)
    args.add_argument('--official-signing',type=Path,required=True)
    args.add_argument('--certificate',required=True)
    v=args.parse_args()
    print(json.dumps(sign(v.seed,v.output,json.loads(v.official_signing.read_bytes()),v.certificate),sort_keys=True))
