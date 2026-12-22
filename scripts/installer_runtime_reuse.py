"""Read-only S5 evaluation of an existing digest with protected, authenticated references."""
from hashlib import sha256
import os
from pathlib import Path
import re
import stat
from typing import NamedTuple, Optional

import qualification
from installer_runtime_contents import RuntimeContentsError, project_runtime_rows, verified_descriptor
from installer_runtime_package import MAX_INVENTORY, _check_tree, _opened
from native_installation import SUPPORT
from zeroos_doctor import proof_rows


_HASH = re.compile(r'[0-9a-f]{64}')
_ENTRY = {'manifestSHA256', 'inventorySHA256', 'installedDigest', 'volumeUUID', 'parentFileID', 'digestFileID'}


class ProtectedRelease(NamedTuple):
    """The census reader supplies signed release pins and an independently authenticated placement."""
    manifest: str
    inventory: str
    digest: Optional[str]
    placement: Optional[dict]


def _require(condition, message):
    if not condition:
        raise RuntimeContentsError(message)


def _hash(value):
    return type(value) is str and _HASH.fullmatch(value) is not None


def _reference(value):
    _require(isinstance(value, ProtectedRelease) and _hash(value.manifest) and _hash(value.inventory),
             'A protected release could not be verified.')
    if value.digest is None:
        # Only the authenticated census reader can classify a pre-runtime release as absent.
        _require(value.placement is None, 'A pre-runtime release has unexpected placement evidence.')
        return (value.manifest, value.inventory, None, None)
    row = value.placement
    _require(_hash(value.digest) and type(row) is dict and set(row) == _ENTRY
             and (row['manifestSHA256'], row['inventorySHA256'], row['installedDigest']) == value[:3],
             'A protected runtime is missing its matching placement record.')
    identity = tuple(row[key] for key in ('volumeUUID', 'parentFileID', 'digestFileID'))
    _require(all(type(number) is int and 0 < number < 1 << bits for number, bits in zip(identity,(128,64,64))),
             'A protected runtime has an invalid placement identity.')
    return (*value[:3], identity)


def _protected(observed, target):
    _require(type(observed) is dict and set(observed) == {'selected','retained','unsettled'}
             and type(observed['retained']) is tuple and type(observed['unsettled']) is tuple,
             'The protected runtime history is unavailable.')
    selected = _reference(observed['selected'])
    retained = tuple(sorted((_reference(item) for item in observed['retained']), key=lambda row: row[0]))
    pending = []
    for pair in observed['unsettled']:
        _require(type(pair) is tuple and len(pair) == 2, 'An unsettled update lacks its protected releases.')
        pending.append((_reference(pair[0]), _reference(pair[1])))
    pending.sort(key=lambda pair: (pair[0][0], pair[1][0]))

    manifests = {}
    identities = {}
    for group in ((selected,), retained, *pending):
        for ref in group:
            manifest, _, digest, identity = ref
            _require(manifests.setdefault(manifest, ref) == ref, 'A protected release has conflicting evidence.')
            if digest is not None:
                _require(identities.setdefault(digest, identity) == identity,
                         'A protected runtime has conflicting placement identities.')
    _require(target in identities, 'The existing runtime has no protected placement identity.')
    return (selected, retained, tuple(pending)), identities[target]


def verify_referenced_runtime(driver, volume, raw_inventory, inventory_pin, descriptor_bytes, read_protected):
    """Return the observed (volume UUID, runtime-parent file ID, digest file ID), never a reuse grant.

    The installer must supply its live custody owner and a complete authenticated census of
    the selected release, all retained releases, and both sides of any unsettled attempt.
    An unreferenced path has a separate admission path. No directory listing can supply a reference.
    """
    _require(type(raw_inventory) is bytes and 0 < len(raw_inventory) <= MAX_INVENTORY
             and _hash(inventory_pin) and sha256(raw_inventory).hexdigest() == inventory_pin,
             'The target runtime inventory is unverified.')
    rows = list(proof_rows(raw_inventory).values())
    descriptor = verified_descriptor(descriptor_bytes, rows)
    digest = descriptor['installedDigest']
    with driver.require_custody():
        login = qualification.actual_account()
        home = Path(login['home'])
        _require(home == driver.home and login['uid'] == os.getuid(), 'The approved installation login changed.')
        before, identity = _protected(read_protected(), digest)
        with _opened(None, home/SUPPORT, directory=True) as (support, info):
            _require(info.st_uid == login['uid'] and not info.st_mode & 0o022,
                     'The installation support directory is unsafe.')
            with _opened(support, 'runtimes', directory=True, device=info.st_dev) as (runtimes, runtime_info):
                with _opened(runtimes, 'mlx', directory=True, device=info.st_dev) as (parent, parent_info):
                    for entry in (runtime_info, parent_info):
                        _require(entry.st_uid == login['uid'] and stat.S_IMODE(entry.st_mode) == 0o700,
                                 'The installed runtime parent is unsafe.')
                    with _opened(parent, digest, directory=True, device=info.st_dev) as (child, child_info):
                        uuid, parent_id, child_id = identity
                        _require(child_info.st_uid == login['uid'] and volume.identity(parent) == [uuid,parent_id]
                                 and volume.identity(child) == [uuid,child_id],
                                 'A protected runtime or its parent was replaced.')
                        _check_tree(parent, digest, project_runtime_rows(rows), info.st_dev)
                        _require(_protected(read_protected(), digest) == (before, identity)
                                 and volume.identity(parent) == [uuid,parent_id]
                                 and volume.identity(child) == [uuid,child_id]
                                 and qualification.actual_account() == login,
                                 'The protected runtime selection changed during verification.')
        return identity
