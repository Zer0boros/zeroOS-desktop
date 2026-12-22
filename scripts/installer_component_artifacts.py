"""Read-only component admission and private offline staging.

The signed Controller's verified inventory SHA is an input from its package
owner. The chosen file, its directory and a companion checksum on that media
never supply trust. This module has no installed mutation or app launch entry.
"""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, replace
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import uuid
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from installer_owned_python import OwnedPython



MAX_ARTIFACT_BYTES = 4 * 1024**3
MAX_INVENTORY_BYTES = 16 * 1024**2
MAX_PIN_BYTES = 256 * 1024
COMPONENT_PINS = {'mlx': 'server/mlx-offline-component.json', 'omlx': 'server/omlx/release.json'}
DIGEST = re.compile(r'[0-9a-f]{64}\Z')
VERSION = re.compile(r'[0-9]{1,4}(?:\.[0-9]{1,4}){2}\Z')
NAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9._+-]{0,199}\Z')
DIST = re.compile(r'[a-z0-9]+(?:-[a-z0-9]+)*\Z')
DIST_VERSION = re.compile(r'[0-9]{1,4}(?:\.[0-9]{1,4}){1,2}\Z')


class ComponentArtifactError(ValueError):
    """Public error has no input paths or command output."""


def valid_digest(value):
    return isinstance(value, str) and DIGEST.fullmatch(value) is not None


def version_tuple(value):
    if not isinstance(value, str) or not VERSION.fullmatch(value):
        raise ComponentArtifactError('The component version could not be verified.')
    return tuple(map(int, value.split('.')))


@dataclass(frozen=True)
class Artifact:
    name: str
    sha256: str
    size: int | None


@dataclass(frozen=True)
class ComponentPin:
    component: str
    version: str
    artifacts: tuple[Artifact, ...]
    python_version: str | None = None
    python_sha256: str | None = None
    wheel_versions: tuple[tuple[str, str], ...] = ()
    app_bundle_id: str | None = None
    app_cdhash: str | None = None
    app_info_sha256: str | None = None
    app_seal_sha256: str | None = None
    app_seal_bytes: int | None = None
    owned_python: OwnedPython | None = None


def canonical_path(value):
    path = Path(value).absolute()
    if path.resolve(strict=True) != path:
        raise ComponentArtifactError('Choose a regular local file without symbolic links.')
    return path


def fingerprint(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_size, info.st_nlink, info.st_mtime_ns, info.st_ctime_ns)


@contextmanager
def stable_file(value, maximum, *, size=None):
    """Open a bounded regular file once and verify that it stayed the same."""
    try:
        path = canonical_path(value)
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, 'rb') as file:
            info = os.fstat(file.fileno())
            if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not 0 < info.st_size <= maximum
                    or size is not None and info.st_size != size or not os.path.samestat(info, path.lstat())):
                raise ComponentArtifactError('The file type or size differs from the approved component.')
            yield file, info.st_size
            if (fingerprint(info) != fingerprint(os.fstat(file.fileno()))
                    or fingerprint(info) != fingerprint(path.lstat()) or path.resolve(strict=True) != path):
                raise ComponentArtifactError('The file changed during verification.')
    except OSError as error:
        raise ComponentArtifactError('The local component file could not be read.') from error


def hash_artifact(path, *, expected_size=None, destination=None):
    with stable_file(path, MAX_ARTIFACT_BYTES, size=expected_size) as (file, size):
        digest = hashlib.sha256()
        remaining = size
        while remaining:
            block = file.read(min(remaining, 1024**2))
            if not block:
                raise ComponentArtifactError('The component file was truncated.')
            digest.update(block)
            if destination is not None:
                destination.write(block)
            remaining -= len(block)
        return digest.hexdigest()


def approved_blob(path, digest, limit, size=None):
    if not valid_digest(digest):
        raise ComponentArtifactError('The component has no trusted fingerprint.')
    with stable_file(path, limit, size=size) as (file, count):
        content = file.read(count+1)
        if len(content)!=count or hashlib.sha256(content).hexdigest()!=digest:
            raise ComponentArtifactError('The component manifest fingerprint differs.')
    return content


def _artifact(name, digest, size, suffix):
    if (not isinstance(name, str) or not NAME.fullmatch(name) or not name.endswith(suffix)
            or not valid_digest(digest) or size is not None and
            (type(size) is not int or not 0 < size <= MAX_ARTIFACT_BYTES)):
        raise ComponentArtifactError('Invalid component artifact pin.')
    return Artifact(name,digest,size)


def _omlx(value):
    try:
        version_tuple(value['version'])
        if (type(value['schema']) is not int or value['schema'] != 2 or value['platform'] != 'darwin'
                or value['arch'] != 'arm64' or value['bundleIdentifier'] != 'app.omlx'
                or not isinstance(value['codeDirectoryHash'], str)
                or not re.fullmatch(r'[0-9a-f]{40}',value['codeDirectoryHash'])
                or not valid_digest(value['infoSha256']) or not valid_digest(value['codeResourcesSha256'])
                or type(value['codeResourcesBytes']) is not int or not 0 < value['codeResourcesBytes'] <= 64 * 1024**2
                or value['interpreter'] != 'Python/cpython-3.11/bin/python3.11'):
            raise ComponentArtifactError('The oMLX pin is incompatible.')
        artifact = _artifact(value['artifact'],value['artifactSha256'],None,'.dmg')
    except (IndexError, KeyError, TypeError) as error:
        raise ComponentArtifactError('The oMLX pin is unavailable.') from error
    return ComponentPin('omlx', value['version'], (artifact,), app_bundle_id='app.omlx',
                        app_cdhash=value['codeDirectoryHash'], app_info_sha256=value['infoSha256'],
                        app_seal_sha256=value['codeResourcesSha256'], app_seal_bytes=value['codeResourcesBytes'])


def _mlx(value):
    if (not isinstance(value, dict) or set(value)!={'schema','platform','arch','version','python','wheels'}
            or type(value['schema']) is not int or value['schema'] != 1 or value['platform']!='darwin'
            or value['arch']!='arm64'):
        raise ComponentArtifactError('The MLX offline wheel manifest is incompatible.')
    version = value['version']
    version_tuple(version)
    python = value['python']
    if (not isinstance(python,dict) or set(python)!={'version','sha256'}
            or not valid_digest(python['sha256']) or version_tuple(python['version'])[:2] < (3,11)
            or version_tuple(python['version'])[0]!=3):
        raise ComponentArtifactError('The MLX Python pin is incompatible.')
    rows = value['wheels']
    if not isinstance(rows,list) or not 2 <= len(rows) <= 128:
        raise ComponentArtifactError('The MLX offline wheel list is incomplete.')
    files, distributions = set(), {}
    artifacts=[]
    for row in rows:
        if not isinstance(row,dict) or set(row)!={'name','sha256','bytes','distribution','version'}:
            raise ComponentArtifactError('The wheel entry must contain one exact package and digest.')
        if type(row['bytes']) is not int:
            raise ComponentArtifactError('A wheel needs an exact byte count.')
        artifact=_artifact(row['name'],row['sha256'],row['bytes'],'.whl')
        dist=row['distribution']
        wheel_version=row['version']
        if not isinstance(wheel_version, str) or not DIST_VERSION.fullmatch(wheel_version):
            raise ComponentArtifactError('The wheel list contains an invalid package version.')
        if (not isinstance(dist,str) or not DIST.fullmatch(dist) or dist in distributions
                or artifact.name.casefold() in files or not artifact.name.startswith(dist.replace('-','_')+'-'+wheel_version+'-')):
            raise ComponentArtifactError('The wheel list contains a duplicate or inconsistent package.')
        files.add(artifact.name.casefold())
        distributions[dist]=wheel_version
        artifacts.append(artifact)
    if (distributions.get('mlx') != version or 'mlx-lm' not in distributions or
            sum(artifact.size for artifact in artifacts) > MAX_ARTIFACT_BYTES):
        raise ComponentArtifactError('The wheel list does not match the approved MLX version.')
    return ComponentPin('mlx',version,tuple(artifacts),python['version'],python['sha256'],tuple(distributions.items()))


def load_component_pin(release, expected_inventory_sha256, component):
    """Use the fixed inventory sibling and the component's fixed release path."""
    if component not in COMPONENT_PINS:
        raise ComponentArtifactError('Unknown runtime component.')
    try:
        release = canonical_path(release)
        if not release.is_dir():
            raise ComponentArtifactError('The installed release could not be identified.')
        from zeroos_doctor import proof_rows
        proof = release.parent/(release.name+'.inventory.json')
        rows = proof_rows(approved_blob(proof,expected_inventory_sha256,MAX_INVENTORY_BYTES))
        relative=COMPONENT_PINS[component]
        row=rows.get(relative)
        if not row or row['type']!='file':
            raise ComponentArtifactError('This release has no approved offline file for that component.')
        value=json.loads(approved_blob(release/relative,row['sha256'],MAX_PIN_BYTES,row['bytes']))
        if component!='mlx':
            return _omlx(value)
        from installer_owned_python import owned_from_inventory
        pin = _mlx(value)
        return replace(pin,owned_python=owned_from_inventory(release,rows,pin.python_version,pin.python_sha256))
    except ComponentArtifactError:
        raise
    except (OSError, ValueError, KeyError, TypeError, RecursionError) as error:
        raise ComponentArtifactError('The signed component manifest could not be verified.') from error


def _source_pairs(pin, selected):
    if pin.component=='omlx':
        return [(Path(selected),pin.artifacts[0])]
    folder=canonical_path(selected)
    if not folder.is_dir() or {entry.name for entry in folder.iterdir()} != {artifact.name for artifact in pin.artifacts}:
        raise ComponentArtifactError('Choose the exact approved wheel folder.')
    return [(folder/artifact.name,artifact) for artifact in pin.artifacts]


def stage_approved_component(pin, selected, private_parent, *, installed_version=None):
    """Copy exact verified bytes into this run's private directory, never an app slot.

    Callers own native approval, quiescence, extraction, dependency closure
    qualification and any later effect. An interrupted copy is not an install.
    """
    if installed_version is not None and version_tuple(installed_version)>version_tuple(pin.version):
        raise ComponentArtifactError('The selected component would replace a newer version.')
    try:
        parent = canonical_path(private_parent)
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY
        with ExitStack() as opened:
            parent_fd = os.open(parent, flags)
            opened.callback(os.close, parent_fd)
            info = os.fstat(parent_fd)
            if (not os.path.samestat(info, parent.lstat()) or info.st_uid != os.getuid()
                    or stat.S_IMODE(info.st_mode) != 0o700):
                raise ComponentArtifactError('The component staging folder must be private.')
            source = _source_pairs(pin, selected)
            for path, artifact in source:
                if hash_artifact(path, expected_size=artifact.size) != artifact.sha256:
                    raise ComponentArtifactError('A local file does not match the approved component.')
            if not os.path.samestat(info, parent.lstat()):
                raise ComponentArtifactError('The component staging folder changed.')
            name = 'component-' + uuid.uuid4().hex
            os.mkdir(name, mode=0o700, dir_fd=parent_fd)
            scratch_fd = os.open(name, flags, dir_fd=parent_fd)
            opened.callback(os.close, scratch_fd)
            for path, artifact in source:
                output_fd = os.open(artifact.name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                                    mode=0o600, dir_fd=scratch_fd)
                with os.fdopen(output_fd, 'wb') as output:
                    digest = hash_artifact(path, expected_size=artifact.size, destination=output)
                    if digest != artifact.sha256:
                        raise ComponentArtifactError('The verified file changed before staging completed.')
                    output.flush()
                    os.fchmod(output.fileno(), 0o400)
                    os.fsync(output.fileno())
            os.fsync(scratch_fd)
            os.fsync(parent_fd)
            scratch = parent/name
            if (not os.path.samestat(info, parent.lstat())
                    or not os.path.samestat(os.fstat(scratch_fd), scratch.lstat())):
                raise ComponentArtifactError('The component staging folder changed.')
            return scratch
    except ComponentArtifactError:
        raise
    except (OSError, TypeError, ValueError) as error:
        raise ComponentArtifactError('The approved component could not be staged.') from error
