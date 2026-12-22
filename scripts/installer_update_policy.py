"""Release policy for the candidate installer and its read-only preview."""

from hashlib import sha256
from hmac import compare_digest
import json
from pathlib import Path
import os
import plistlib
import re
import secrets
import struct
import subprocess
import time
from uuid import UUID

from installer_issuer_runtime import ISSUER_APP

# Enable only with qualified stopped snapshots and post-start recovery.
LIVE_UPDATES_ENABLED = False

GRANT_RESOURCE = Path('Contents/Resources/installer-update-activation-v1.json')
GRANT_MEMBER = GRANT_RESOURCE.name
GRANT_LIMIT = 2048
_MAX_WINDOW = 48 * 60 * 60
_HOST_PREVIEW = object()
_TARGET_PATTERNS = {
    'releaseID': r'[A-Za-z0-9_-]{1,80}',
    'buildVersion': r'[1-9][0-9]{0,11}',
    'productCommit': r'[0-9a-f]{40}',
    'productTree': r'[0-9a-f]{40}',
    'runtimeInventorySha256': r'[0-9a-f]{64}',
    'matchedManifestSha256': r'[0-9a-f]{64}',
}


def grant_path(package):
    return Path(package).absolute()/ISSUER_APP/GRANT_RESOURCE


def mac_binding(salt):
    """Use the platform UUID locally; only its per-grant digest is retained."""
    try:
        result = subprocess.run(['/usr/sbin/ioreg', '-rd1', '-a', '-c', 'IOPlatformExpertDevice'],
                               stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                               check=True, timeout=5, env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'})
        rows = plistlib.loads(result.stdout) if len(result.stdout) <= 131072 else None
        if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
            raise ValueError()
        device = UUID(rows[0]['IOPlatformUUID'])
        if not device.int:
            raise ValueError()
        return sha256(b'zeroOS local update Mac v1\0' + bytes.fromhex(salt) + device.bytes).hexdigest()
    except (OSError, ValueError, TypeError, KeyError, AttributeError, subprocess.SubprocessError):
        raise ValueError('This computer could not be verified for the update.') from None


def _encoded(row):
    return json.dumps(row, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode('ascii')


def _matches(value, pattern):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def _decode(raw):
    row = json.loads(raw) if 0 < len(raw) <= GRANT_LIMIT else None
    if (not isinstance(row, dict) or _encoded(row) != raw
            or set(row) != {'schema', 'previous', 'target', 'appsPayloadSha256', 'machineSalt', 'machineDigest',
                            'issuedAt', 'expiresAt'}
            or type(row['schema']) is not int or row['schema'] != 1):
        raise ValueError('Invalid installer update authorization.')
    prior, target = row['previous'], row['target']
    if (not isinstance(prior, list) or len(prior) != 2 or not _matches(prior[0], r'[0-9a-f]{64}')
            or not _matches(prior[1], r'[0-9a-f]{64}:[0-9a-f]{40}') or not isinstance(target, dict)
            or set(target) != set(_TARGET_PATTERNS)
            or any(not _matches(target[key], pattern) for key, pattern in _TARGET_PATTERNS.items())
            or int(target['buildVersion']) <= 69194 or not _matches(row['machineSalt'], r'[0-9a-f]{32}')
            or not _matches(row['appsPayloadSha256'], r'[0-9a-f]{64}')
            or not _matches(row['machineDigest'], r'[0-9a-f]{64}')
            or type(row['issuedAt']) is not int or type(row['expiresAt']) is not int
            or not 0 < row['expiresAt']-row['issuedAt'] <= _MAX_WINDOW):
        raise ValueError('Invalid installer update authorization.')
    return row


def _target(profile, inventory_sha, matched_sha):
    return {**{key: profile[key] for key in ('releaseID', 'buildVersion', 'productCommit', 'productTree')},
            'runtimeInventorySha256': inventory_sha, 'matchedManifestSha256': matched_sha}


# Each verified starting source may receive the target builds qualified from it.
# A signed package still binds a single starting manifest and a single target.
_EXACT_TRANSITIONS = {
    ('69195', 'a744b402171e1694ade8d1fc3deb290bc84d74ac', 'da8840a3cde1544720fb24a6b70321c892d81de2'): ('69196',),
    ('69196', '819cf64a8a95bdd57ab221124920756817aee7d3', 'dfdcde63454f3854846a1572fbdcb067ff1db381'): ('69197',),
    ('69197', '0cea5ff46cbb96c59ba156c51677063ad6716974', 'f2d9c929913312356fbd3f026de3e3fe59f74507'): ('69198',),
    ('69198', '1b6f5fdc1cdf3bde4ef9e13339daeeac84f05676', '0ae78d02352c11fa274842acc447b221319604eb'): ('69199',),
    ('69199', '15060003b5092ab073db74e75c9318c55e7eb981', '899bb5fde55244e0efdcdbbaa9f0d5dec5aaafdf'): ('69200',),
    ('69200', '21c37e4a03fba749d72d6b9c8f30320e19365e81', 'c2923f2a715f8018a86410b715abca10e8cafc74'): ('69201', '69202'),
    ('69201', '5ae3369310a1ae63e9d4d12e22e4be622f1f9920', '7708059a1795efc53234111e2d9285590a369b0a'): ('69202',),
    ('69202', 'dd0675af888c388668063b8321ed785c1b2d9531', 'c7bffe3da9c7979514fdebbf351ef59a951a64e8'): ('69203',),
}


def supported_scoped_transition(previous_profile, target_profile):
    """Limit locally signed grants to reviewed predecessor and target builds."""
    previous = previous_profile.get('buildVersion')
    target = target_profile.get('buildVersion')
    if previous == '69194':
        return _matches(target, _TARGET_PATTERNS['buildVersion']) and int(target) > 69194
    source = (previous, previous_profile.get('productCommit'), previous_profile.get('productTree'))
    return target in _EXACT_TRANSITIONS.get(source, ())


def make_scoped_grant(previous, prior, profile, inventory_sha, matched_sha, apps_sha, *, now=None):
    """Issue the private input for a matched package after verifying the predecessor."""
    if not supported_scoped_transition(prior['releaseProfile'], profile):
        raise ValueError('This installer is not authorized to update this version on this computer.')
    issued = int(time.time()) if now is None else now
    salt = secrets.token_hex(16)
    raw = _encoded({'schema': 1, 'previous': list(previous[1:]), 'target': _target(profile, inventory_sha, matched_sha),
                    'appsPayloadSha256': apps_sha, 'machineSalt': salt, 'machineDigest': mac_binding(salt),
                    'issuedAt': issued, 'expiresAt': issued + _MAX_WINDOW})
    _decode(raw)
    return raw


def read_grant(package):
    from installer_launcher_handoff import immutable_input
    path = grant_path(package)
    if not os.path.lexists(path):
        return None
    raw = immutable_input(path, limit=GRANT_LIMIT)
    _decode(raw)
    return raw


def _target_matches(row, incoming):
    return row['target'] == _target(incoming['releaseProfile'], incoming['runtimeInventorySha256'],
                                   incoming['matchedManifestSha256'])


def package_grant_matches(raw, incoming, package, generated):
    from installer_app_payload import apps_payload_sha256
    row = _decode(raw)
    return ('zVid' not in incoming and sha256(raw).hexdigest() == incoming.get('activationGrantSHA256')
            and _target_matches(row, incoming) and row['appsPayloadSha256'] == apps_payload_sha256(
                package, verified_apps=incoming['apps'], generated=generated))


def allows_scoped_update(package, previous, incoming, prior, *, sealed_grant=_HOST_PREVIEW, now=None):
    """Additional admission for verified update inputs, never a recovery decision."""
    if 'cutover' not in incoming or 'activationGrantSHA256' not in incoming or 'zVid' in incoming:
        return False
    try:
        if not supported_scoped_transition(prior['releaseProfile'], incoming['releaseProfile']):
            return False
        raw = read_grant(package)
        if raw is None or not compare_digest(sha256(raw).hexdigest(), incoming['activationGrantSHA256']):
            return False
        if sealed_grant is not _HOST_PREVIEW and (sealed_grant is None or not compare_digest(raw, sealed_grant)):
            return False
        row = _decode(raw)
        stamp = int(time.time()) if now is None else now
        return (row['issuedAt'] <= stamp < row['expiresAt'] and row['previous'] == list(previous[1:])
                and _target_matches(row, incoming)
                and compare_digest(row['machineDigest'], mac_binding(row['machineSalt'])))
    except (OSError, KeyError, TypeError, ValueError, RecursionError, AttributeError, subprocess.SubprocessError):
        return False
