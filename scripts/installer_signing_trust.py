"""Distribution trust rules. This module never signs code or selects a trust line."""
from dataclasses import dataclass
from pathlib import Path
import re
import subprocess
import tempfile
from typing import Optional, Tuple

import local_signing

ROLES = ('zeroOS.app', 'ZER0.app', 'helper', 'issuer', 'carrier', 'outer')
_TEAM = re.compile(r'[A-Z0-9]{10}')
_IDENTIFIER = re.compile(r'(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z0-9][A-Za-z0-9-]*')
_BUILD = re.compile(r'[1-9][0-9]{0,8}')
_DR = re.compile(r'^designated =>[ \t]+([^\r\n]+)$', re.MULTILINE)


class SigningTrustError(ValueError):
    pass


@dataclass(frozen=True)
class SigningDescriptor:
    kind: str
    identifiers: Tuple[Tuple[str, str], ...]
    entitlement_profile: Optional[str] = None
    team: Optional[str] = None
    self_signer: Optional[Tuple[str, ...]] = None


def _matches(pattern, value):
    return type(value) is str and pattern.fullmatch(value) is not None


def _digest(value, length):
    return _matches(re.compile(r'[0-9a-f]{'+str(length)+'}'), value)


def _certificate_pins(value):
    if (type(value) is not dict or set(value) != {'certificateSHA256', 'certificateSHA1'}
            or not _digest(value['certificateSHA256'], 64) or not _digest(value['certificateSHA1'], 40)):
        raise SigningTrustError('Invalid signing certificate pins.')
    return value['certificateSHA256'], value['certificateSHA1']


def read_manifest_signing(manifest, *, allow_legacy=False):
    """Read only these manifest fields. This does not verify or admit a package."""
    if type(manifest) is not dict or type(manifest.get('schema')) is not int:
        raise SigningTrustError('Invalid package signing descriptor.')
    if manifest['schema'] == 2 and allow_legacy is True and 'signing' not in manifest:
        try:
            value = local_signing.validate(manifest.get('localSigning'))
        except ValueError as error:
            raise SigningTrustError('Invalid legacy signing descriptor.') from error
        return SigningDescriptor('legacy-local', tuple(sorted(value['applications'].items())),
                                 self_signer=(value['certificateSHA256'], value['certificateSHA1']))
    value = manifest.get('signing')
    if (manifest['schema'] != 3 or 'localSigning' in manifest or type(value) is not dict
            or type(value.get('schema')) is not int or value['schema'] != 2):
        raise SigningTrustError('Invalid package signing descriptor.')
    kind = value.get('kind')
    keys = {'schema', 'kind', 'identifiers', 'entitlementProfile'}
    if kind == 'developer-id':
        keys.add('team')
    elif kind == 'self':
        keys.add('selfSigner')
    else:
        raise SigningTrustError('Unknown signing line.')
    if set(value) != keys or not _digest(value['entitlementProfile'], 64):
        raise SigningTrustError('Invalid package signing descriptor.')
    identifiers = value['identifiers']
    if (type(identifiers) is not dict or set(identifiers) != set(ROLES)
            or any(not _matches(_IDENTIFIER, identity) or len(identity) > 255
                   for identity in identifiers.values())
            or len({identity.casefold() for identity in identifiers.values()}) != len(ROLES)
            or any(identity.endswith('.self') != (kind == 'self') for identity in identifiers.values())):
        raise SigningTrustError('Invalid signing role identifiers.')
    roles = tuple(sorted(identifiers.items()))
    if kind == 'developer-id':
        if not _matches(_TEAM, value['team']):
            raise SigningTrustError('Invalid Developer ID team.')
        return SigningDescriptor(kind, roles, value['entitlementProfile'], team=value['team'])
    signer = value['selfSigner']
    return SigningDescriptor(kind, roles, value['entitlementProfile'],
                             self_signer=('ad-hoc',) if signer == 'ad-hoc' else _certificate_pins(signer))


def same_line(left, right):
    """Release-specific entitlements and artifact digests are verified separately."""
    return (left.kind, left.team, left.self_signer, left.identifiers) == (
        right.kind, right.team, right.self_signer, right.identifiers)


def official_requirement(expected, role):
    """The caller supplies the independently trusted line and the exact code role."""
    identifier = dict(expected.identifiers).get(role)
    if (expected.kind != 'developer-id' or not _matches(_TEAM, expected.team)
            or not _matches(_IDENTIFIER, identifier) or len(identifier) > 255):
        raise SigningTrustError('No official signing requirement for this role.')
    return (
        f'identifier "{identifier}" and anchor apple generic'
        ' and certificate 1[field.1.2.840.113635.100.6.2.6]'
        ' and certificate leaf[field.1.2.840.113635.100.6.1.13]'
        f' and certificate leaf[subject.OU] = "{expected.team}"'
    )


def parse_build_version(value):
    if not _matches(_BUILD, value):
        raise SigningTrustError('Invalid signed build version.')
    return int(value, 10)


def _command(*argv):
    # Strict verification reads the signed bundle's resources, which can take longer on a cold mount.
    timeout = 180 if argv[:2] == ('/usr/bin/codesign', '--verify') else 30
    try:
        result = subprocess.run(argv, check=True, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                                timeout=timeout, env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'})
    except (OSError, subprocess.SubprocessError, UnicodeError) as error:
        raise SigningTrustError('The code signature or requirement could not be verified.') from error
    return result.stdout


def _compiled(requirement, destination, command):
    command('/usr/bin/csreq', '-r='+requirement, '-b', str(destination))
    try:
        data = destination.read_bytes()
    except OSError as error:
        raise SigningTrustError('The compiled designated requirement is unavailable.') from error
    if not data:
        raise SigningTrustError('The compiled designated requirement is empty.')
    return data


def _verify_official_code(code, base, external, command):
    """Caller binds these reads to the same code object through existing custody."""
    path = str(Path(code).absolute())
    reported = command('/usr/bin/codesign', '--display', '-r-', path)
    actual = _DR.findall(reported)
    if len(actual) != 1:
        raise SigningTrustError('The sealed designated requirement is missing or unreadable.')
    with tempfile.TemporaryDirectory(prefix='zeroos-signing-requirement-', dir='/private/tmp') as directory:
        scratch = Path(directory)
        if _compiled(base, scratch/'expected', command) != _compiled(actual[0], scratch/'sealed', command):
            raise SigningTrustError('The sealed designated requirement differs from the signing role.')
    command('/usr/bin/codesign', '--verify', '--strict', '-R='+external, path)


def verify_official_artifact(expected, candidate, role, code, *, command=_command):
    """Build-time verification with a line from independent release inputs."""
    if not same_line(expected, candidate):
        raise SigningTrustError('The package signing line differs from the verifier.')
    base = official_requirement(expected, role)
    _verify_official_code(code, base, base, command)


def verify_running_role(expected, own_role, verify_running_signature):
    """Authenticate this verifier before using a candidate's signing evidence."""
    own_requirement = official_requirement(expected, own_role)
    try:
        team = verify_running_signature(own_requirement)
    except Exception as error:
        raise SigningTrustError('The running verifier signature could not be verified.') from error
    if type(team) is not str or team != expected.team:
        raise SigningTrustError('The running verifier has no matching verified team.')
    return team


def verify_official_carrier_signature(expected, carrier, manifest_pin, *, command=_command):
    if not _digest(manifest_pin, 64):
        raise SigningTrustError('Invalid sealed carrier manifest digest.')
    base = official_requirement(expected, 'carrier')
    external = f'({base}) and info[IncomingManifestSHA256] = "{manifest_pin}"'
    _verify_official_code(carrier, base, external, command)


def verify_official_peer(expected, candidate, own_role, verify_running_signature, role, code, *,
                         observed_version, minimum, command=_command):
    """Verify an exact peer role using the independently verified running role."""
    verify_running_role(expected, own_role, verify_running_signature)
    if not same_line(expected, candidate):
        raise SigningTrustError('The package signing line differs from the verifier.')
    floor = 2 if role == 'issuer' else 1
    if type(minimum) is not int or not floor <= minimum <= 999_999_999:
        raise SigningTrustError('Invalid minimum signed build version.')
    if parse_build_version(observed_version) < minimum:
        raise SigningTrustError('The signed peer build is too old.')
    base = official_requirement(expected, role)
    # Verify the same exact signed string that was parsed. A lexical lower bound
    # in Apple's Info predicate would not establish the numeric floor.
    external = f'({base}) and info[CFBundleVersion] = "{observed_version}"'
    _verify_official_code(code, base, external, command)
