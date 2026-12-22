"""Read-only official v4 helper proof from the signed manifest and verified ZER0 resource."""
from contextlib import ExitStack
from dataclasses import dataclass
from hashlib import sha256
import os
from pathlib import Path
import stat

import key_helper_pin as helper
from installer_release_description import _parse
from installer_maintenance_engine import canonical
import installer_signing_trust as trust


_FIELDS = {'schema', 'kind', 'team', 'role', 'identifier', 'helperVersion', 'arch', 'size',
           'sha256', 'cdhash', 'codeDirectoryFlags', 'componentLockSHA256'}
_NAME = Path(helper.HELPER_RELATIVE).name
_REFUSAL = 'The official key helper cannot be verified.'
COMPONENT_RESOURCE = 'zeroos-key-helper-component.json'


class HelperRefusal(ValueError):
    pass


@dataclass(frozen=True)
class HelperComponent:
    """Facts decoded from the exact digest-bound component lock by its owner."""
    sha256: str
    generation: int
    minimum_peer_build: int


@dataclass(frozen=True)
class HelperSignature:
    """Strict check against the supplied requirement on the very same held file."""
    sealed_requirement: bytes
    satisfies_external: bool
    sha256: str
    cdhash: str


@dataclass(frozen=True)
class VerifiedHelper:
    identity: str
    minimum_peer_build: int


def compiled_helper_requirement(expected):
    """Compile the independent role requirement in memory."""
    from installer_held_helper_signature import compile_requirement
    return compile_requirement(trust.official_requirement(expected, 'helper'))


def canonical_lock(sha256, generation, minimum_peer_build):
    if (not trust._digest(sha256, 64) or type(generation) is not int or generation != 4
            or type(minimum_peer_build) is not int or not 1 <= minimum_peer_build <= 999_999_999):
        raise HelperRefusal(_REFUSAL)
    return canonical({'schema': 1, 'sha256': sha256, 'generation': generation,
                      'minimumPeerBuild': minimum_peer_build})


def read_component(raw):
    if type(raw) is not bytes or not 0 < len(raw) <= 1024:
        raise HelperRefusal(_REFUSAL)
    try:
        value = _parse(raw)
        component = HelperComponent(value['sha256'], value['generation'], value['minimumPeerBuild'])
        if raw != canonical_lock(component.sha256, component.generation, component.minimum_peer_build):
            raise HelperRefusal(_REFUSAL)
        return component
    except (ValueError, KeyError, TypeError, RecursionError):
        raise HelperRefusal(_REFUSAL) from None


def observe_signature(fd, requirement):
    from installer_held_helper_signature import held_signature
    try:
        return HelperSignature(*held_signature(fd, requirement))
    except (ValueError, OSError, TypeError):
        raise HelperRefusal(_REFUSAL) from None


def verify_viewer_helper(viewer, pin, expected):
    """Hold the signed viewer, lock and ancestor bindings through the complete helper proof."""
    from installer_public_delivery import _pin as hold_member
    try:
        viewer = Path(viewer)
        if not viewer.is_absolute() or '..' in viewer.parts or viewer.name != 'ZER0.app':
            raise HelperRefusal(_REFUSAL)
        raw_pin = canonical(pin)
        _pin(raw_pin, expected)
        with ExitStack() as held:
            parent = os.open('/', os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
            held.callback(os.close, parent)
            for name in viewer.parent.parts[1:]:
                parent = hold_member(held, parent, name, directory=True, sealed=False)
            app = hold_member(held, parent, viewer.name, directory=True)
            contents = hold_member(held, app, 'Contents', directory=True)
            resources = hold_member(held, contents, 'Resources', directory=True)
            lock = hold_member(held, resources, COMPONENT_RESOURCE, directory=False)
            trust.verify_official_artifact(expected, expected, 'ZER0.app', viewer)
            lock_bytes = os.pread(lock, 1025, 0)
            return verify_helper(raw_pin, expected, lock_bytes, parent, app,
                                 read_component=read_component, observe_signature=observe_signature)
    except (ValueError, OSError, KeyError, TypeError, RecursionError):
        raise HelperRefusal(_REFUSAL) from None


def _pin(raw, expected):
    if (type(raw) is not bytes or not 0 < len(raw) <= 4096
            or type(expected) is not trust.SigningDescriptor or expected.kind != 'developer-id'
            or dict(expected.identifiers).get('helper') != helper.IDENTIFIER):
        raise HelperRefusal(_REFUSAL)
    value = _parse(raw)
    if type(value) is not dict or set(value) != _FIELDS:
        raise HelperRefusal(_REFUSAL)
    numbers = {'schema':2, 'helperVersion':4, 'codeDirectoryFlags':helper.REQUIRED_FLAGS}
    if (any(type(value[k]) is not int or value[k] != wanted for k,wanted in numbers.items())
            or value['kind'] != 'developer-id' or value['role'] != 'helper'
            or value['team'] != expected.team or value['identifier'] != helper.IDENTIFIER
            or value['arch'] != 'arm64' or type(value['size']) is not int
            or not 0 < value['size'] <= helper.MAX_HELPER
            or not all(trust._digest(value[field],length) for field,length in (
                ('sha256',64), ('cdhash',40), ('componentLockSHA256',64)))):
        raise HelperRefusal(_REFUSAL)
    return value


def _check_file(fd, pin):
    info = os.fstat(fd)
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
            or not info.st_mode & stat.S_IXUSR or info.st_mode & 0o022
            or info.st_size != pin['size']):
        raise HelperRefusal(_REFUSAL)
    raw = os.pread(fd, info.st_size + 1, 0)
    if len(raw) != info.st_size or sha256(raw).hexdigest() != pin['sha256']:
        raise HelperRefusal(_REFUSAL)
    return raw


def verify_helper(raw_pin, expected, lock_bytes, applications_fd, verified_viewer_fd, *,
                  read_component, observe_signature):
    """Verify one fixed installed member without executing the helper or accessing its store.

    read_component consumes only the authenticated lock bytes. observe_signature
    receives the held executable descriptor and external Developer ID requirement;
    it must measure the exact code object it verifies. A fixture cannot serve as
    either observer for an actual installation.
    """
    try:
        pin = _pin(raw_pin, expected)
        requirement = trust.official_requirement(expected, 'helper')
        if type(lock_bytes) is not bytes or not lock_bytes or sha256(lock_bytes).hexdigest() != pin['componentLockSHA256']:
            raise HelperRefusal(_REFUSAL)
        component = read_component(lock_bytes)
        if (type(component) is not HelperComponent or component.sha256 != pin['sha256']
                or type(component.generation) is not int or component.generation != pin['helperVersion']
                or type(component.minimum_peer_build) is not int or not 1 <= component.minimum_peer_build <= 999_999_999):
            raise HelperRefusal(_REFUSAL)
        directories = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        with ExitStack() as held:
            parents = [(applications_fd, 'ZER0.app', verified_viewer_fd)]
            directory = verified_viewer_fd
            for name in ('Contents', 'Helpers'):
                child = os.open(name, directories, dir_fd=directory)
                held.callback(os.close, child)
                parents.append((directory, name, child))
                directory = child
            fd = os.open(_NAME, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
            held.callback(os.close, fd)
            parents.append((directory, _NAME, fd))

            def check_names():
                if os.listdir(directory) != [_NAME]:
                    raise HelperRefusal(_REFUSAL)
                for parent, name, child in reversed(parents):
                    if not os.path.samestat(os.stat(name, dir_fd=parent, follow_symlinks=False), os.fstat(child)):
                        raise HelperRefusal(_REFUSAL)

            check_names()
            initial = os.fstat(fd)
            raw = _check_file(fd, pin)
            if helper.code_signature(raw) != {'identifier':pin['identifier'], 'cdhash':pin['cdhash'],
                                              'flags':pin['codeDirectoryFlags']}:
                raise HelperRefusal(_REFUSAL)
            compiled = compiled_helper_requirement(expected)
            signature = observe_signature(fd, requirement)
            if (type(signature) is not HelperSignature or signature.satisfies_external is not True
                    or type(signature.sealed_requirement) is not bytes or signature.sealed_requirement != compiled
                    or signature.sha256 != pin['sha256'] or signature.cdhash != pin['cdhash']):
                raise HelperRefusal(_REFUSAL)
            _check_file(fd, pin)
            if os.fstat(fd).st_ctime_ns != initial.st_ctime_ns:
                raise HelperRefusal(_REFUSAL)
            check_names()
        return VerifiedHelper(pin['sha256']+':'+pin['cdhash'], component.minimum_peer_build)
    except Exception as error:
        # External observers are independent and can report platform errors.
        # Avoid disclosing application, account or filesystem details.
        if isinstance(error, HelperRefusal):
            raise
        raise HelperRefusal(_REFUSAL) from None
