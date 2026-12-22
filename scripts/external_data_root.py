"""Local authority proof for the optional production data root on an APFS drive."""

import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess

from qualification import real

UUID = r'[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}'
DEV_ID = r'[1-9][0-9]{0,19}'
MNT_RDONLY, MNT_LOCAL, MNT_IGNORE_OWNERSHIP, MNT_SNAPSHOT = 1, 0x1000, 0x200000, 0x40000000
PENDING_JOURNAL = 'portable-restore.pending.json'


def assert_no_pending(configuration):
    if os.path.lexists(Path(configuration) / PENDING_JOURNAL):
        raise ValueError('Portable restore is incomplete. Finish or roll back through offline recovery before starting.')


def validate_binding(value):
    if (not isinstance(value, dict) or set(value) != {'version', 'uuid', 'inode', 'storeId'}
            or type(value['version']) is not int or value['version'] != 1
            or not isinstance(value['uuid'], str) or not re.fullmatch(UUID, value['uuid'])
            or not isinstance(value['inode'], str) or not re.fullmatch(DEV_ID, value['inode'])
            or int(value['inode']) > 2**64 - 1
            or not isinstance(value['storeId'], str) or not re.fullmatch('[A-Za-z0-9-]{1,80}', value['storeId'])):
        raise ValueError('Invalid external data drive binding')
    return value


def target_path(root):
    root = Path(root)
    if (root.parts[:2] != ('/', 'Volumes') or len(root.parts) < 4
            or '..' in root.parts or any(not part or part.startswith('.') for part in root.parts[2:])
            or any(ord(char) < 32 or ord(char) == 127 for char in str(root))):
        raise ValueError('Choose a data folder on a supported external drive under /Volumes.')
    return root


def pinned_probe(release, uid):
    """Use only the native package inventory's original read-only helper bytes."""
    from zeroos_doctor import proof_rows
    release = Path(release)
    inventory = real(release.parent / (release.name + '.inventory.json'), uid, 'file')
    with inventory.open('rb') as stream:
        raw = stream.read(16 * 1024 * 1024 + 1)
    if len(raw) > 16 * 1024 * 1024:
        raise ValueError('External data drive verifier inventory is too large')
    rows = proof_rows(raw)
    candidates = [name for name in rows if re.fullmatch(r'\.zeroos-runtime/zeroos-volume-identity-[0-9a-f]{64}', name)]
    if len(candidates) != 1:
        raise ValueError('External data drive verifier is unavailable')
    name = candidates[0]
    row, helper = rows[name], real(release / name, uid, 'file')
    observed = helper.stat()
    if (row['type'] != 'file' or stat.S_IMODE(observed.st_mode) != row['mode']
            or not observed.st_mode & stat.S_IXUSR or observed.st_size != row['bytes']
            or not 0 < observed.st_size <= 4 * 1024 * 1024
            or hashlib.sha256(helper.read_bytes()).hexdigest() != row['sha256']):
        raise ValueError('External data drive verifier differs from the release')

    def run(directory):
        result = subprocess.run([str(helper), str(directory)], capture_output=True, check=True, timeout=5,
                                env={'PATH': '/usr/bin:/bin'})
        current = helper.lstat()
        if (len(result.stdout) > 2048 or result.stderr or
                (current.st_dev, current.st_ino, current.st_size, current.st_mtime_ns, current.st_ctime_ns) !=
                (observed.st_dev, observed.st_ino, observed.st_size, observed.st_mtime_ns, observed.st_ctime_ns)):
            raise ValueError('External data drive verifier changed')
        return json.loads(result.stdout)

    return run


def volume_identity(directory, uid, probe):
    real(directory, uid, 'directory')
    before = directory.lstat()
    facts = probe(directory)
    after = directory.lstat()
    keys = {'available', 'dev', 'ino', 'owner', 'flags', 'flagsExt', 'apfs', 'systemDataMount', 'uuid'}
    if (not isinstance(facts, dict) or set(facts) != keys or facts['available'] is not True
            or facts['apfs'] is not True or facts['systemDataMount'] is not False
            or any(type(facts[k]) is not int for k in ('dev', 'owner', 'flags', 'flagsExt'))
            or facts['flags'] & (MNT_RDONLY | MNT_IGNORE_OWNERSHIP | MNT_SNAPSHOT)
            or not facts['flags'] & MNT_LOCAL or not isinstance(facts['uuid'], str)
            or not re.fullmatch(UUID, facts['uuid'])
            or before.st_ino > 2**53 - 1 or (facts['dev'], facts['ino']) != (before.st_dev, str(before.st_ino))
            or (after.st_dev, after.st_ino, after.st_uid, after.st_mode) !=
               (before.st_dev, before.st_ino, before.st_uid, before.st_mode)):
        raise ValueError('External data drive must be a writable local APFS volume with ownership enabled.')
    return before, facts['uuid']


def observe(root, uid, *, release=None, probe=None):
    """Prove both the selected directory and its owned publication parent."""
    root = target_path(root)
    probe = pinned_probe(release, uid) if probe is None else probe
    try:
        parent, parent_uuid = volume_identity(root.parent, uid, probe)
        leaf, leaf_uuid = volume_identity(root, uid, probe)
    except FileNotFoundError as error:
        raise ValueError('External data drive or selected data folder is missing. Reconnect the original drive.') from error
    if parent.st_dev != leaf.st_dev or parent_uuid != leaf_uuid:
        raise ValueError('External data folder and its parent must be on the same mounted drive.')
    return leaf, leaf_uuid


def check(root, expected, uid, *, release=None, probe=None):
    expected = validate_binding(expected)
    leaf, uuid = observe(root, uid, release=release, probe=probe)
    if (uuid, str(leaf.st_ino)) != (expected['uuid'], expected['inode']):
        raise ValueError('External data drive or selected data folder was replaced. Choose it again through native recovery.')
    return leaf
