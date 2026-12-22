"""Public installer role identity from independent build inputs or the running issuer."""
import ctypes
import re

from installer_issuer_runtime import ISSUER_ID
from installer_runtime_members import build_only_member
from installer_signing_trust import (
    SigningDescriptor, SigningTrustError, official_requirement, read_manifest_signing, verify_running_role,
)


PUBLIC_ROLES = {
    'issuer': ISSUER_ID,
    'carrier': 'local.zeroos.update-delivery',
    'outer': 'local.zeroos.installer.delivery',
}


def require_public_line(expected):
    if (type(expected) is not SigningDescriptor or expected.kind != 'developer-id'
            or any(dict(expected.identifiers).get(role) != identity for role, identity in PUBLIC_ROLES.items())):
        raise SigningTrustError('The expected public installer role identities differ.')
    return expected


def public_signing_line(descriptor):
    """The descriptor must come from the independent release input or sealed program."""
    return require_public_line(read_manifest_signing({'schema': 3, 'signing': descriptor}))


def _native_issuer_team(requirement):
    # This symbol is absent in legacy modes. The native implementation also
    # requires the exact generated issuer requirement for its own signature.
    check = ctypes.CDLL(None).zeroos_installer_own_team
    check.argtypes = [ctypes.c_char_p, ctypes.c_void_p, ctypes.c_size_t]
    check.restype = ctypes.c_int
    output = ctypes.create_string_buffer(11)
    if check(requirement.encode('ascii'), output, len(output)) != 1:
        raise SigningTrustError('The signed issuer could not verify its own role.')
    if output.raw[-1] != 0:
        raise SigningTrustError('The verified issuer team is malformed.')
    return output.value.decode('ascii')


def require_running_issuer(descriptor):
    expected = public_signing_line(descriptor)
    verify_running_role(expected, 'issuer', _native_issuer_team)
    return expected


def running_issuer_engine(descriptor):
    """Verified running engine number for the official floor writer."""
    expected = public_signing_line(descriptor)
    requirement = official_requirement(expected, 'issuer')
    try:
        verify = ctypes.CDLL(None).zeroos_installer_own_engine
        verify.argtypes = [ctypes.c_char_p]
        verify.restype = ctypes.c_int
        engine = verify(requirement.encode('ascii'))
    except (AttributeError, OSError, ctypes.ArgumentError) as error:
        raise SigningTrustError('The running installer engine could not be verified.') from error
    if type(engine) is not int or not 2 <= engine <= 999_999_999:
        raise SigningTrustError('The running installer engine could not be verified.')
    return engine


def verified_running_issuer(expected, *, executable_sha256, cdhash):
    """Observe this process under caller custody using its own independently authenticated W2 pins."""
    expected = require_public_line(expected)
    if (type(executable_sha256) is not str or not re.fullmatch('[0-9a-f]{64}', executable_sha256)
            or type(cdhash) is not str or not re.fullmatch('[0-9a-f]{40}', cdhash)):
        raise SigningTrustError('The running installer has no verified executable identity.')
    requirement = official_requirement(expected, 'issuer')
    try:
        verify = ctypes.CDLL(None).zeroos_installer_own_identity
        verify.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p]
        verify.restype = ctypes.c_int
        engine = verify(requirement.encode('ascii'), executable_sha256.encode('ascii'), cdhash.encode('ascii'))
    except (AttributeError, OSError, ctypes.ArgumentError) as error:
        raise SigningTrustError('The running installer identity could not be verified.') from error
    if type(engine) is not int or not 2 <= engine <= 999_999_999:
        raise SigningTrustError('The running installer identity could not be verified.')
    return {'team': expected.team, 'identifier': ISSUER_ID, 'role': 'issuer',
            'executableSHA256': executable_sha256, 'engine': engine}


def require_runtime_members(names, *, rows=None):
    """The frozen issuer and the signed runtime cannot carry private build or receipt producers."""
    if any(build_only_member(name, row=rows.get(name) if rows is not None else None) for name in names):
        raise SigningTrustError('Release build tools are not runtime members.')
