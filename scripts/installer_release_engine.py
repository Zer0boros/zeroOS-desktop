"""Measure the issuer built for qualification; evidence is a release-process check."""
import ast
import base64
import binascii
from hashlib import sha256
import io
import re
import zipfile

from installer_public_signing import public_signing_line
from installer_release_description import DESCRIPTION_MEMBER, carried_member, decode, verify_carried


# The build observer supplies the inputs consumed by the actual compiler/linker,
# freezer and signer. buildSettings includes generated mode flags, SDK/toolchain
# identity, and invocation settings. The native inventory is the exact production issuer load order.
AUTHORITY_ROLES = frozenset({
    'nativeEntrySource', 'nativeFinderSource', 'nativeActionTable', 'buildSettings',
    'signingIdentity', 'entitlements', 'profile', 'frozenStdlib', 'frozenStdlibHeader',
    'nativePinsHeader', 'nativeModules',
})
_CONTRACT = 'shared/contracts/contentLayout.json'
_ENTRY = 'installer_unified_entry'


def _digest(role, members):
    """Versioned SHA-256 over unambiguous length-framed names and exact bytes."""
    result = sha256(('zeroos-engine-'+role+'-v1\0').encode('ascii'))
    for name in sorted(members):
        tag = name.encode('ascii')
        raw = members[name]
        if type(raw) is not bytes or not raw:
            raise ValueError('Missing engine input bytes.')
        result.update(len(tag).to_bytes(4, 'big'))
        result.update(tag)
        result.update(len(raw).to_bytes(8, 'big'))
        result.update(raw)
    return result.hexdigest()


def _sealed_members(encoded):
    try:
        data = base64.b64decode(encoded, validate=True)
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            names = archive.namelist()
            if len(names) != len(set(names)) or not {_ENTRY+'.py', 'validation_network_profile.py', _CONTRACT, DESCRIPTION_MEMBER} <= set(names):
                raise ValueError('Incomplete or ambiguous issuer payload.')
            description = archive.read(DESCRIPTION_MEMBER)
            decoded = decode(description)
            carried = {carried_member(row['manifestSHA256']) for row in decoded['starts'] if row['manifest'] == 'mac-or-carried'}
            if not carried.issubset(names):
                raise ValueError('Incomplete carried release data.')
            verify_carried(decoded, {name:archive.read(name) for name in carried})
            release_names = carried | {DESCRIPTION_MEMBER}
            code = {}
            for name in set(names) - release_names:
                if name != _CONTRACT and not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*\.py', name):
                    raise ValueError('Unknown issuer member.')
                code[name] = archive.read(name)
            return (_digest('closure', code), {name:archive.read(name) for name in sorted(release_names)}, code)
    except (binascii.Error, zipfile.BadZipFile, RuntimeError, NotImplementedError) as exc:
        raise ValueError('The issuer ZIP could not be measured.') from exc


def _program_identity(program):
    if type(program) is not str:
        raise ValueError('Missing issuer program.')
    first, separator, body = program.partition('\n')
    data = re.fullmatch(r"DATA='([A-Za-z0-9+/=]+)'", first)
    if not separator or data is None or not body.startswith('ENTRY='+repr(_ENTRY)+'\n'):
        raise ValueError('Official unified release program required.')
    closure, release_data, code = _sealed_members(data.group(1))
    names = tuple(release_data)
    # The emitted source lists exactly the release data names in one expression.
    # Normalize only that literal and DATA, preserving the rest byte for byte.
    binding = 'release_members={name:z.read(name) for name in '+repr(names)+'}\n'
    lines = body.splitlines(keepends=True)
    if [line for line in lines if line.startswith('release_members=')] != [binding]:
        raise ValueError('Cannot bind the program to these release members.')
    signing_lines = [line for line in lines if line.startswith('official_signing=')]
    if len(signing_lines) != 1:
        raise ValueError('Missing independent official signing descriptor.')
    public_signing_line(ast.literal_eval(signing_lines[0][len('official_signing='):]))
    wrapper = 'DATA=<verified ZIP>\n'+''.join('release_members=<verified members>\n' if line == binding else line for line in lines)
    return closure, wrapper.encode('utf-8'), release_data, code


def inspect_engine(program, authority_inputs):
    """Hash the actual official _payload result and immutable build input snapshots.

    This function neither authenticates the build observer nor measures a disk
    image. The S9 stage receipt must bind this observation to the final artifact.
    """
    if type(authority_inputs) is not dict or set(authority_inputs) != AUTHORITY_ROLES:
        raise ValueError('Incomplete engine build inputs.')
    inputs = dict(authority_inputs)
    modules = inputs.pop('nativeModules')
    from installer_owned_native_paths import ISSUER_LOAD_ORDER
    if type(modules) is not dict or set(modules) != set(ISSUER_LOAD_ORDER):
        raise ValueError('Invalid native runtime inventory.')
    closure, inputs['wrapper'], release_data, code = _program_identity(program)
    inputs.update(('nativeModules/'+name, raw) for name, raw in modules.items())
    identity = {'closureSHA256':closure, 'authoritySHA256':_digest('authority', inputs)}
    return identity, release_data, code


def engine_identity(program, authority_inputs):
    return inspect_engine(program, authority_inputs)[0]


# 205 X4: the approved engine lock. Its SHA-256 is the journaled locks.engineLock. It pins the
# engine version and the issuer code closure, which depend only on the source checkout. The
# authority digest also measures stage-2 signed native modules and sitting signing inputs, so it
# is recorded in the stage-5 evidence (X9) and is not part of a lock approved before stage 1.
LOCK_LIMIT = 64*1024


def engine_lock(program, engine_version):
    """Canonical engine-lock bytes for one official unified program."""
    from rollback_kit import encoded
    closure, _, _, code = _program_identity(program)
    if type(engine_version) is not str or not re.fullmatch(r'[1-9][0-9]{0,8}', engine_version):
        raise ValueError('Invalid engine version.')
    return encoded({'schema':1, 'engineVersion':engine_version, 'closureSHA256':closure, 'codeMembers':sorted(code)})


def reference_lock(source, official_signing, release_profile, engine_version):
    """Recreate the lock from a checkout before the sitting. Release data never enters the closure."""
    import runpy
    from pathlib import Path
    from installer_release_description import clean_install_description
    source = Path(source)
    builder = runpy.run_path(str(source/'scripts/installer-entry-build.py'))
    description = clean_install_description(dict(releaseProfile=release_profile, matchedManifestSha256='0'*64,
                                                 runtimeInventorySha256='0'*64), '0'*64)
    program = builder['_payload'](source, qualification=False, unified_official=True,
                                  release_members={DESCRIPTION_MEMBER:description}, official_signing=official_signing)
    return engine_lock(program, engine_version)


def approved_lock(lock, lock_pin, engine_version):
    """The journaled lock bytes, checked before anything is built."""
    from rollback_kit import encoded
    import json
    try:
        value = json.loads(lock) if type(lock) is bytes and 0 < len(lock) <= LOCK_LIMIT else None
    except (ValueError, UnicodeError):
        value = None
    if (sha256(lock if type(lock) is bytes else b'').hexdigest() != lock_pin or type(value) is not dict
            or set(value) != {'schema', 'engineVersion', 'closureSHA256', 'codeMembers'} or encoded(value) != lock
            or value['schema'] != 1 or value['engineVersion'] != engine_version):
        raise ValueError('The approved engine lock differs from the journaled engine lock or engine version.')
    return lock


def stage_engine(lock, lock_pin, captured, signing_roles, engine_version):
    """Stage 5: refuse an engine that differs from the approved lock; return the evidence record."""
    approved_lock(lock, lock_pin, engine_version)
    if type(captured) is not dict or set(captured) != (AUTHORITY_ROLES - {'signingIdentity', 'entitlements', 'profile'}) | {'program'}:
        raise ValueError('The issuer build did not report every engine input.')
    authority = {**{key:value for key, value in captured.items() if key != 'program'}, **signing_roles}
    identity = inspect_engine(captured['program'], authority)[0]
    if engine_lock(captured['program'], engine_version) != lock:
        raise ValueError('The built issuer engine differs from the approved engine lock.')
    modules = authority.pop('nativeModules')
    return {'lockSHA256':lock_pin, 'engineVersion':engine_version, **identity,
            'inputs':{**{role:sha256(raw).hexdigest() for role, raw in authority.items()},
                      'program':sha256(captured['program'].encode('utf-8')).hexdigest()},
            'nativeModules':{name:sha256(raw).hexdigest() for name, raw in sorted(modules.items())}}
