"""Resolve both immutable package pins supplied to the enrolled Mac's Finder updater."""
from hashlib import sha256
import os
from pathlib import Path
import plistlib
import re
import subprocess

from installer_issuer_runtime import real_directory
from installer_launcher_handoff import immutable_input
from installer_public_signing import require_public_line
from installer_signing_trust import (
    SigningTrustError, _command, verify_official_carrier_signature, verify_running_role,
)


PAYLOAD = '.zeroOS-update'
SHORTCUT = 'Update zeroOS.app'
CARRIER = 'Update Authentication.bundle'
IDENTIFIER = 'local.zeroos.update-delivery'
META = {'CFBundleIdentifier': IDENTIFIER, 'CFBundlePackageType': 'BNDL', 'CFBundleVersion': '1'}
FIELDS = {'IncomingManifestSHA256': r'[0-9a-f]{64}', 'PreviousManifestSHA256': r'[0-9a-f]{64}',
          'KeyHelperIdentity': r'[0-9a-f]{64}:[0-9a-f]{40}'}
INCOMPLETE = 'Open Update zeroOS inside the complete extracted update folder. Both versions must stay together.'
INVALID = 'This update download could not be verified. Get a fresh copy for this computer and open its Update zeroOS app.'


def _verify_carrier(bundle, signer, info):
    # Each consumed value is part of the signature requirement. Even a file
    # replacement between reading Info.plist and verification cannot exchange pins.
    requirement = ('anchor apple generic and certificate leaf = H"' + signer + '" and '
                   'certificate leaf[field.1.2.840.113635.100.6.1.13] exists and identifier "' + IDENTIFIER + '"')
    for key in FIELDS:
        requirement += ' and info[' + key + '] = "' + info[key] + '"'
    subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '-R=' + requirement, str(bundle)],
                   check=True, timeout=30, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'})


def resolve(package, delivery_signer_sha1):
    """Only the compiled issuer supplies the expected signer; neither input comes from the caller's choices."""
    if not isinstance(delivery_signer_sha1, str) or not re.fullmatch(r'[0-9a-fA-F]{40}', delivery_signer_sha1):
        raise ValueError(INVALID)
    try:
        incoming = real_directory(package)
        if incoming.name != 'incoming' or incoming.parent.name != PAYLOAD:
            raise ValueError(INCOMPLETE)
        payload = real_directory(incoming.parent)
        real_directory(payload.parent)
        previous = real_directory(payload/'previous')
        carrier = real_directory(payload/CARRIER)
        raw = immutable_input(carrier/'Contents/Info.plist', limit=4096)
    except (ValueError, OSError):
        raise ValueError(INCOMPLETE) from None
    try:
        info = plistlib.loads(raw, fmt=plistlib.FMT_BINARY)
        if (not isinstance(info, dict) or set(info) != set(META) | set(FIELDS)
                or any(info[key] != value for key, value in META.items())
                or any(not isinstance(info[key], str) or not re.fullmatch(pattern, info[key])
                       for key, pattern in FIELDS.items())
                or info['IncomingManifestSHA256'] == info['PreviousManifestSHA256']):
            raise ValueError(INVALID)
        _verify_carrier(carrier, delivery_signer_sha1.upper(), info)
        packages = []
        for path, key in ((incoming, 'IncomingManifestSHA256'), (previous, 'PreviousManifestSHA256')):
            manifest = immutable_input(path/'installation-package.json', limit=4*1024*1024)
            if sha256(manifest).hexdigest() != info[key]:
                raise ValueError(INVALID)
            packages.append((path, info[key], info['KeyHelperIdentity']))
        return tuple(packages)
    except (OSError, ValueError, TypeError, RecursionError, plistlib.InvalidFileException, subprocess.SubprocessError):
        raise ValueError(INVALID) from None


def verify_public_carrier(bundle, expected, *, own_role, verify_running_signature, command=_command, held_info=None):
    """Read the fixed, signed v2 carrier within the caller's verified delivery custody."""
    expected = require_public_line(expected)
    if own_role not in ('issuer', 'outer'):
        raise SigningTrustError('The running role cannot verify a public carrier.')
    verify_running_role(expected, own_role, verify_running_signature)
    bundle = real_directory(bundle)
    if bundle.name != CARRIER:
        raise SigningTrustError('The public carrier has the wrong role path.')
    contents = real_directory(bundle / 'Contents')
    if os.path.lexists(contents / 'MacOS'):
        raise SigningTrustError('The public carrier must be codeless.')
    path = contents / 'Info.plist'
    raw = immutable_input(path, limit=4096, require_owner=False)
    if held_info is not None and (type(held_info) is not bytes or raw != held_info):
        raise SigningTrustError('The public carrier metadata changed.')
    try:
        info = plistlib.loads(raw, fmt=plistlib.FMT_BINARY)
    except (ValueError, TypeError, RecursionError, plistlib.InvalidFileException) as error:
        raise SigningTrustError('The public carrier metadata is invalid.') from error
    metadata = {**META, 'CFBundleVersion': '2'}
    key = 'IncomingManifestSHA256'
    if (type(info) is not dict or set(info) != set(metadata) | {key}
            or any(info[field] != value for field, value in metadata.items())
            or type(info[key]) is not str or not re.fullmatch(FIELDS[key], info[key])):
        raise SigningTrustError('The public carrier metadata is invalid.')
    verify_official_carrier_signature(expected, bundle, info[key], command=command)
    if os.path.lexists(contents / 'MacOS') or immutable_input(path, limit=4096, require_owner=False) != raw:
        raise SigningTrustError('The public carrier changed during verification.')
    return info[key]
