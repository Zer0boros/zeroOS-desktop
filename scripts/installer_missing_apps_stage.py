"""Private staging for an already-approved Install-over-missing-apps attempt."""

from contextlib import contextmanager, ExitStack
from dataclasses import dataclass
import os
from pathlib import Path
import shutil
import stat

import native_installation as installation
import installer_missing_apps_stage_claim as claims
from installer_maintenance_engine import CutoverRefusal
from installer_retention import RetentionHold

REFUSAL = 'The private installation files could not be verified. Keep zeroOS closed.'
OPEN_DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


@dataclass(frozen=True)
class _Stage:
    path: Path
    parent_identity: tuple
    identity: tuple
    inventory: tuple


@contextmanager
def _pinned_parent(path, volume, expected):
    fd = os.open(installation.directory(path.parent), OPEN_DIRECTORY)
    try:
        def check():
            if (tuple(volume.identity(fd) or ()) != expected
                    or tuple(volume.identity_at(path.parent) or ()) != expected
                    or not os.path.samestat(os.fstat(fd), path.parent.lstat())):
                raise CutoverRefusal(REFUSAL)
        check()
        yield fd, check
        check()
    finally:
        os.close(fd)


class MissingAppsStage:
    """The process that copied the files holds and can spend this exact inventory."""

    def __init__(self, driver, volume, stages):
        self._driver = driver
        self._volume = volume
        self._stages = stages
        self._spent = False

    def verify_for_publication(self):
        if self._spent:
            raise CutoverRefusal(REFUSAL)
        with self._driver.require_custody():
            for stage in self._stages:
                with _pinned_parent(stage.path, self._volume, stage.parent_identity) as (parent, _):
                    if claims.inventory(parent, stage.path.name, self._volume, stage.identity) != dict(stage.inventory):
                        raise CutoverRefusal(REFUSAL)
        self._spent = True

    def discard(self):
        if self._spent:
            raise CutoverRefusal(REFUSAL)
        self._spent = True
        with self._driver.require_custody():
            try:
                with ExitStack() as held:
                    verified = []
                    for stage in self._stages:
                        parent, check = held.enter_context(_pinned_parent(stage.path, self._volume, stage.parent_identity))
                        entries = claims.inventory(parent, stage.path.name, self._volume, stage.identity)
                        if entries != dict(stage.inventory):
                            raise CutoverRefusal(REFUSAL)
                        verified.append((parent, stage, check, entries))
                    claims_in_order = []
                    for parent, stage, check, entries in verified:
                        claim = claims.Claim(held, parent, stage.path.name, check, self._volume, stage.identity, entries)
                        claim.park()
                        claims_in_order.append(claim)
                    # Hold the entire attempt if the last stage disagrees. No unlink before this point.
                    for claim in claims_in_order:
                        claim.verify_all()
                    for claim in reversed(claims_in_order):
                        claim.dispose()
            except (OSError, RetentionHold):
                raise CutoverRefusal(REFUSAL) from None


def copy_private_stages(driver, volume):
    from desktop_release import verify_release
    from installer_signing_trust import read_manifest_signing, verify_official_artifact
    from installer_starting_release import _verify_official_helper
    from rollback_kit import inventory

    with driver.require_custody():
        if driver.records is None or any(os.path.lexists(driver.slots[role]) for role in ('viewer', 'controller')):
            raise CutoverRefusal(REFUSAL)
        driver.verify_offer(driver.new_hash)
        incoming = driver.incoming
        package = driver.request.incoming[0]
        apps = driver.staged['controller'].parent
        sources = {apps: [(installation.directory(package/app), apps/app) for app in installation.APPS]}
        if driver.request.action == 'update-apps-absent':
            runtime = driver.staged['runtime']
            sources[runtime.parent] = [(installation.directory(package/'releases'/incoming['releaseID']), runtime),
                                       (installation.regular(package/'release-inventory.json'), driver.staged['inventory'])]
        elif driver.request.action != 'place-apps':
            raise CutoverRefusal(REFUSAL)
        if any(os.path.lexists(path) for path in sources):
            raise CutoverRefusal(REFUSAL)
        made = []
        try:
            for path, entries in sources.items():
                parent_identity = tuple(volume.identity_at(path.parent) or ())
                if not parent_identity:
                    raise CutoverRefusal(REFUSAL)
                with _pinned_parent(path, volume, parent_identity) as (parent, check):
                    os.mkdir(path.name, 0o700, dir_fd=parent)
                    fd = os.open(path.name, OPEN_DIRECTORY, dir_fd=parent)
                    try:
                        identity = tuple(volume.identity(fd) or ())
                        if not identity:
                            raise CutoverRefusal(REFUSAL)
                        for source, target in entries:
                            check()
                            if tuple(volume.identity_at(path) or ()) != identity:
                                raise CutoverRefusal(REFUSAL)
                            source_identity = source.lstat()
                            if stat.S_ISDIR(source_identity.st_mode):
                                installation.directory(source)
                                shutil.copytree(source, target, symlinks=True)
                            elif stat.S_ISREG(source_identity.st_mode):
                                installation.regular(source)
                                shutil.copy2(source, target, follow_symlinks=False)
                            else:
                                raise CutoverRefusal(REFUSAL)
                            if not os.path.samestat(source_identity, source.lstat()):
                                raise CutoverRefusal(REFUSAL)
                        os.fsync(fd)
                        os.fsync(parent)
                        made.append((path, parent_identity, identity))
                    finally:
                        os.close(fd)

            def snapshot():
                result = []
                for path, parent_identity, identity in made:
                    with _pinned_parent(path, volume, parent_identity) as (parent, _):
                        node = os.open(path.name, OPEN_DIRECTORY, dir_fd=parent)
                        try:
                            names = set(os.listdir(node))
                            if (tuple(volume.identity(node) or ()) != identity
                                    or names != {target.name for _, target in sources[path]}):
                                raise CutoverRefusal(REFUSAL)
                        finally:
                            os.close(node)
                        observed = claims.inventory(parent, path.name, volume, identity)
                    result.append(_Stage(path, parent_identity, identity, tuple(observed.items())))
                return tuple(result)

            copied = snapshot()
            line = read_manifest_signing(incoming)
            for role, app in (('controller', 'zeroOS.app'), ('viewer', 'ZER0.app')):
                if inventory(driver.staged[role]) != incoming['apps'][app]:
                    raise CutoverRefusal(REFUSAL)
                verify_official_artifact(driver.expected_signing, line, app, driver.staged[role])
            _verify_official_helper(driver.staged['viewer'], incoming['keyHelper'], driver.expected_signing)
            if driver.request.action == 'update-apps-absent':
                proof = driver.staged['inventory']
                if installation.sha(proof) != incoming['runtimeInventorySha256']:
                    raise CutoverRefusal(REFUSAL)
                verify_release(driver.staged['runtime'], proof, profile=incoming['releaseProfile'])

            if snapshot() != copied:
                raise CutoverRefusal(REFUSAL)
            return MissingAppsStage(driver, volume, copied)
        except (OSError, RetentionHold):
            # Keep partial private preparation. Restart cannot prove the live copy.
            raise CutoverRefusal(REFUSAL) from None
