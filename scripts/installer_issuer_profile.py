"""Check the exact offline Developer ID profile and issuer signature."""
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
import plistlib
import re
import subprocess
import tempfile

from installer_issuer_runtime import ISSUER_ID, ISSUER_PROFILE, file_pin, issuer_bundle, public_issuer_bundle
from installer_owner_profile_cms import read_profile
from installer_profile_decoder import decode_profile
from installer_public_signing import PUBLIC_ROLES, require_public_line
from installer_signing_trust import (
    SigningTrustError, _command as _role_command, _verify_official_code, official_requirement, verify_running_role,
)
from validation_network import deny_build_arguments


_APP = 'com.apple.application-identifier'
_TEAM = 'com.apple.developer.team-identifier'
_GROUPS = 'keychain-access-groups'


def _command(*args):
    return subprocess.run(deny_build_arguments(list(args)),stdin=subprocess.DEVNULL,capture_output=True,
                          check=True,timeout=30,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'}).stdout


def journal_entitlements(raw):
    value = plistlib.loads(raw)
    group = value.get(_APP) if isinstance(value,dict) else None
    if (not isinstance(group,str) or not re.fullmatch(r'[A-Z0-9]{10}\.local\.zeroos\.installer\.entry',group)
            or set(value)!={_APP,_TEAM,_GROUPS}
            or value[_TEAM]!=group.split('.')[0] or value[_GROUPS]!=[group]):
        raise ValueError('Only the issuer-specific Keychain access group is allowed.')
    return value


def _profile_matches(profile, entitlements, *, now, allow_expired=False, all_devices=False):
    """Validate the requested restricted entitlements against the decoded profile."""
    group,team = entitlements[_APP],entitlements[_TEAM]
    allowed = profile.get('Entitlements') if isinstance(profile,dict) else None
    if not isinstance(allowed,dict):
        raise ValueError('The Developer ID profile has no entitlement allowlist.')
    if all_devices and (profile.get('ProvisionsAllDevices') is not True or 'ProvisionedDevices' in profile):
        raise ValueError('The public issuer profile must authorize all devices.')
    expiry = profile.get('ExpirationDate')
    platforms = profile.get('Platform',['OSX'])
    certificates = profile.get('DeveloperCertificates')
    groups = allowed.get(_GROUPS)
    # A profile may authorize a team-wide prefix. The issuer itself may
    # still request only its single, exact app identifier and access group.
    def allows(pattern):
        return pattern in (group,team+'.*')
    if (not isinstance(expiry,datetime) or (not allow_expired and expiry.replace(tzinfo=timezone.utc)<=now)
            or not isinstance(platforms,list) or 'OSX' not in platforms
            or profile.get('TeamIdentifier')!=[team]
            or allowed.get(_TEAM)!=team or not allows(allowed.get(_APP))
            or not isinstance(groups,list) or not any(allows(pattern) for pattern in groups)
            or not isinstance(certificates,list) or not certificates
            or any(not isinstance(cert,bytes) or not 0<len(cert)<=65536 for cert in certificates)):
        raise ValueError('The Developer ID profile is expired or does not authorize this installer.')
    return frozenset(sha256(cert).hexdigest() for cert in certificates)


def approved_profile(path, entitlements, *, allow_expired=False, decode=None):
    return _approved_profile(path, entitlements, allow_expired=allow_expired, decode=decode)


def _approved_profile(path, entitlements, *, allow_expired=False, decode=None, all_devices=False, expected_pin=None):
    path = Path(path).absolute()
    if path.resolve(strict=True)!=path:
        raise ValueError('The Developer ID provisioning profile must be a regular local file.')
    cms = read_profile(path)
    pin, size = sha256(cms).hexdigest(),len(cms)
    if expected_pin is not None and pin != expected_pin:
        raise SigningTrustError('The independent public issuer profile pin differs.')
    raw = decode(path,pin,size) if decode is not None else decode_profile(cms)
    payload = plistlib.loads(raw)
    if file_pin(path)!=(pin,size):
        raise ValueError('The Developer ID provisioning profile changed during verification.')
    certificates = _profile_matches(payload,entitlements,now=datetime.now(timezone.utc),
                                    allow_expired=allow_expired,all_devices=all_devices)
    return pin,certificates


def verify_profiled_issuer(entry, expected=None, *, allow_expired=False, decode=None):
    """Check the sealed app plus the independently pinned profile, without launching it."""
    bundle = issuer_bundle(entry)
    raw = _command('/usr/bin/codesign','--display','--entitlements','-','--xml',str(bundle))
    entitlements = journal_entitlements(raw)
    pin, certificates = approved_profile(bundle/ISSUER_PROFILE,entitlements,allow_expired=allow_expired,decode=decode)
    if expected is not None and pin!=expected:
        raise ValueError('The independent issuer provisioning profile pin differs.')
    team = entitlements[_TEAM]
    requirement = ('anchor apple generic and identifier "'+ISSUER_ID+'" and '
                   'certificate leaf[subject.OU] = "'+team+'" and '
                   'certificate leaf[field.1.2.840.113635.100.6.1.13] exists')
    _command('/usr/bin/codesign','--verify','--strict','-R='+requirement,str(bundle))
    _check_signing_certificate(bundle, certificates, _command)
    return pin


def _check_signing_certificate(bundle, certificates, command):
    with tempfile.TemporaryDirectory(prefix='zeroos-issuer-certificate-',dir='/private/tmp') as scratch:
        prefix = str(Path(scratch)/'certificate')
        command('/usr/bin/codesign','--display','--extract-certificates='+prefix,str(bundle))
        digest, size = file_pin(Path(prefix+'0'))
        if not 0<size<=65536 or digest not in certificates:
            raise ValueError('The Developer ID profile does not authorize this signing certificate.')


def verify_public_issuer(entry, expected, profile_pin, *, own_role, verify_running_signature,
                         command=_command, role_command=_role_command, decode=None, observed_identity=None):
    """Check the official issuer in the caller's held delivery custody."""
    expected = require_public_line(expected)
    if own_role not in ('issuer', 'outer'):
        raise SigningTrustError('The running role cannot verify a public issuer.')
    team = verify_running_role(expected, own_role, verify_running_signature)
    if type(profile_pin) is not str or not re.fullmatch(r'[0-9a-f]{64}', profile_pin):
        raise SigningTrustError('Invalid independent public issuer profile pin.')
    bundle, version = public_issuer_bundle(entry)
    base = official_requirement(expected, 'issuer')
    external = f'({base}) and info[CFBundleVersion] = "{version}"'
    if observed_identity is not None:
        held_version, live_cdhash = observed_identity
        if held_version != version or type(live_cdhash) is not str or not re.fullmatch(r'[0-9a-f]{40}', live_cdhash):
            raise SigningTrustError('The public issuer identity differs from the verified running code.')
        external += f' and cdhash H"{live_cdhash}"'
    _verify_official_code(bundle, base, external, role_command)
    raw = command('/usr/bin/codesign', '--display', '--entitlements', '-', '--xml', str(bundle))
    entitlements = journal_entitlements(raw)
    if entitlements[_TEAM] != team or entitlements[_APP] != team + '.' + PUBLIC_ROLES['issuer']:
        raise SigningTrustError('The issuer entitlements differ from the verified team.')
    pin, certificates = _approved_profile(bundle / ISSUER_PROFILE, entitlements, decode=decode,
                                          all_devices=True, expected_pin=profile_pin)
    _check_signing_certificate(bundle, certificates, command)
    return pin
