"""Pinned, pre-signed ZER0 key helper (docs/zer0-key-helper.md).

The helper is built and signed once by the Owner and committed with its pin. Packaging only copies
its bytes. This module never builds, signs or runs it: it checks bytes, mode, embedded identifier
and cdhash against the committed pin, plus (optionally) `codesign --verify` against the pinned DR.
"""
import hashlib
import json
from pathlib import Path
import re
import stat
import struct
import subprocess

HELPER_RELATIVE = 'Contents/Helpers/zer0-key-helper'
SOURCE_BINARY = 'native/zer0/helper/zer0-key-helper'
SOURCE_PIN = 'native/zer0/helper/helper-pin.json'
IDENTIFIER = 'local.zeroos.zer0.keyhelper'
PIN_KEYS = {'schema', 'identifier', 'sha256', 'size', 'cdhash', 'designatedRequirement', 'certificateSHA1', 'arch', 'helperVersion',
            'codeDirectoryFlags'}
# Hardened runtime only (codesign --options runtime, real identity): no adhoc (0x2), linker-signed
# (0x20000), get-task-allow-style debug flags or anything else. Entitlement blobs must be absent.
CS_RUNTIME = 0x10000
REQUIRED_FLAGS = CS_RUNTIME
ENTITLEMENT_SLOTS = {5, 7}  # CSSLOT_ENTITLEMENTS, CSSLOT_DER_ENTITLEMENTS
MAX_HELPER = 8 * 1024 * 1024
CPU_ARM64 = 0x0100000C
LC_CODE_SIGNATURE = 0x1D
CSMAGIC_EMBEDDED_SIGNATURE = 0xFADE0CC0
CSMAGIC_CODEDIRECTORY = 0xFADE0C02
CD_SLOTS = {0} | set(range(0x1000, 0x1005))
CD_HASHES = {1: hashlib.sha1, 2: hashlib.sha256, 3: lambda d: hashlib.sha256(d), 4: hashlib.sha384}
CD_PREFERENCE = (2, 4, 3, 1)  # codesign's displayed CDHash: strongest available, truncated to 20 bytes


class HelperPinError(ValueError):
    pass


def requirement(certificate_sha1):
    return 'identifier "'+IDENTIFIER+'" and certificate leaf = H"'+certificate_sha1+'"'


def validate_pin(value):
    if not isinstance(value, dict) or set(value) != PIN_KEYS or type(value['schema']) is not int or value['schema'] != 1:
        raise HelperPinError('Invalid key helper pin')
    if value['identifier'] != IDENTIFIER or value['arch'] != 'arm64':
        raise HelperPinError('Key helper pin identity differs')
    for key, length in [('sha256', 64), ('cdhash', 40), ('certificateSHA1', 40)]:
        if not isinstance(value[key], str) or not re.fullmatch('[0-9a-f]{'+str(length)+'}', value[key]):
            raise HelperPinError('Invalid key helper pin digest')
    if type(value['size']) is not int or not 0 < value['size'] <= MAX_HELPER or type(value['helperVersion']) is not int or value['helperVersion'] < 1:
        raise HelperPinError('Invalid key helper pin size/version')
    if type(value['codeDirectoryFlags']) is not int or value['codeDirectoryFlags'] != REQUIRED_FLAGS:
        raise HelperPinError('Key helper pin must record hardened runtime flags only')
    if not isinstance(value['designatedRequirement'], str) or re.sub(r'\s+', '', value['designatedRequirement']) != re.sub(r'\s+', '', requirement(value['certificateSHA1'])):
        raise HelperPinError('Key helper pin designated requirement differs')
    return dict(value)


def load_pin(path):
    path = Path(path)
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 4096:
        raise HelperPinError('Key helper pin unavailable')
    try:
        value = json.loads(path.read_bytes())
    except ValueError as error:
        raise HelperPinError('Key helper pin unreadable') from error
    return validate_pin(value)


def code_signature(data):
    """Identifier, cdhash and CodeDirectory flags of a thin arm64 Mach-O's embedded signature (no codesign
    needed). Refuses any embedded entitlements blob: the helper is signed with no entitlements."""
    try:
        magic, cputype, _, _, ncmds, _ = struct.unpack_from('<IiiIII', data, 0)
        if magic != 0xFEEDFACF or cputype != CPU_ARM64:
            raise HelperPinError('Key helper must be a thin arm64 Mach-O')
        offset, signature = 32, None
        for _ in range(ncmds):
            command, size = struct.unpack_from('<II', data, offset)
            if size < 8:
                raise HelperPinError('Key helper load command invalid')
            if command == LC_CODE_SIGNATURE:
                if signature is not None:
                    raise HelperPinError('Key helper has several signatures')
                signature = struct.unpack_from('<II', data, offset+8)
            offset += size
        if signature is None:
            raise HelperPinError('Key helper is unsigned')
        start, length = signature
        blob = data[start:start+length]
        if len(blob) != length or struct.unpack_from('>I', blob, 0)[0] != CSMAGIC_EMBEDDED_SIGNATURE:
            raise HelperPinError('Key helper signature invalid')
        count = struct.unpack_from('>I', blob, 8)[0]
        directories = {}
        for index in range(count):
            slot, at = struct.unpack_from('>II', blob, 12+8*index)
            if slot in ENTITLEMENT_SLOTS:
                raise HelperPinError('Key helper must carry no entitlements')
            if slot not in CD_SLOTS:
                continue
            cd_magic, cd_length = struct.unpack_from('>II', blob, at)
            if cd_magic != CSMAGIC_CODEDIRECTORY or at+cd_length > len(blob):
                raise HelperPinError('Key helper code directory invalid')
            directory = blob[at:at+cd_length]
            hash_type = directory[37]
            ident = struct.unpack_from('>I', directory, 20)[0]
            name = directory[ident:directory.index(b'\0', ident)].decode('ascii')
            if hash_type not in CD_HASHES or hash_type in directories:
                raise HelperPinError('Key helper code directory hash invalid')
            flags = struct.unpack_from('>I', directory, 12)[0]
            directories[hash_type] = (name, CD_HASHES[hash_type](directory).hexdigest()[:40], flags)
    except (struct.error, IndexError, ValueError) as error:
        if isinstance(error, HelperPinError):
            raise
        raise HelperPinError('Key helper Mach-O unreadable') from error
    if not directories or len({name for name, _, _ in directories.values()}) != 1 or len({f for _, _, f in directories.values()}) != 1:
        raise HelperPinError('Key helper code directories inconsistent')
    best = next(t for t in CD_PREFERENCE if t in directories)
    return {'identifier': directories[best][0], 'cdhash': directories[best][1], 'flags': directories[best][2]}


def verify_helper_file(path, pin, *, codesign=False):
    """One shared pin check. Refuses on any byte, mode, identifier or cdhash difference."""
    pin = validate_pin(pin)
    path = Path(path)
    try:
        info = path.lstat()
    except OSError as error:
        raise HelperPinError('Pinned key helper missing') from error
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not info.st_mode & stat.S_IXUSR or info.st_mode & 0o022:
        raise HelperPinError('Pinned key helper must be a private regular executable')
    data = path.read_bytes()
    if len(data) != pin['size'] or hashlib.sha256(data).hexdigest() != pin['sha256']:
        raise HelperPinError('Key helper bytes differ from pin')
    if code_signature(data) != {'identifier': pin['identifier'], 'cdhash': pin['cdhash'], 'flags': pin['codeDirectoryFlags']}:
        raise HelperPinError('Key helper signature differs from pin')
    if codesign:
        subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '-R='+pin['designatedRequirement'], str(path)],
                       check=True, capture_output=True, stdin=subprocess.DEVNULL)
    return pin


def verify_app_helper(app, pin, *, codesign=False):
    """ZER0.app must carry exactly the pinned helper as its only Contents/Helpers entry."""
    helpers = Path(app)/'Contents/Helpers'
    if helpers.is_symlink() or not helpers.is_dir() or sorted(p.name for p in helpers.iterdir()) != [Path(HELPER_RELATIVE).name]:
        raise HelperPinError('ZER0 Helpers must contain only the pinned key helper')
    return verify_helper_file(Path(app)/HELPER_RELATIVE, pin, codesign=codesign)


def expected_out_of_band(pin, expected):
    """Compare the package/committed pin with the helper sha256 and cdhash recorded independently (out of
    band, e.g. in the Owner's build log at signing time), so one commit cannot change binary and pin together."""
    if expected is None:
        return pin
    if not isinstance(expected, str) or not re.fullmatch(r'[0-9a-f]{64}:[0-9a-f]{40}', expected):
        raise HelperPinError('Out-of-band key helper identity must be <sha256>:<cdhash>')
    if expected != pin['sha256']+':'+pin['cdhash']:
        raise HelperPinError('Key helper differs from the out-of-band recorded identity')
    return pin


def committed_pin(root):
    """Committed pin plus a check that the committed binary matches it (never rebuilt)."""
    pin = load_pin(Path(root)/SOURCE_PIN)
    verify_helper_file(Path(root)/SOURCE_BINARY, pin)
    return pin
