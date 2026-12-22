"""Bound the local model artifacts shared by the two managed inference workers."""

import hashlib
import os
import re
import stat
from pathlib import Path


def file_identity(info):
    """Stable fields shared with the runtime fingerprint emitted by Model Library."""
    return (info.st_dev, info.st_ino, info.st_mode, info.st_nlink, info.st_size,
            info.st_mtime_ns, info.st_ctime_ns)


def snapshot_fingerprint(snapshot, *, approved_directory=False, inspect_file=None):
    snapshot = os.fspath(snapshot)
    if (not isinstance(snapshot, str) or not os.path.isabs(snapshot)
            or snapshot != os.fspath(Path(snapshot).resolve(strict=True))
            or (not approved_directory and not re.fullmatch(r"[a-f0-9]{40}", os.path.basename(snapshot)))):
        raise ValueError("Invalid model snapshot")
    root = os.lstat(snapshot)
    if not stat.S_ISDIR(root.st_mode):
        raise ValueError("Invalid model snapshot")
    blobs = (os.path.abspath(os.path.join(snapshot, "../..", "blobs"))
             if os.path.basename(os.path.dirname(snapshot)) == "snapshots" else None)
    digest = hashlib.sha256()
    total = 0

    def add(*fields):
        for item in fields:
            digest.update(os.fsencode(str(item)))
            digest.update(b"\0")

    names = sorted(os.listdir(snapshot), key=os.fsencode)
    if len(names) > 2048 or "config.json" not in names:
        raise ValueError("Invalid model inventory")
    add("zeroos-coding-model-v1", *file_identity(root))
    for name in names:
        location = os.path.join(snapshot, name)
        source = os.lstat(location)
        link = ""
        target = location
        if stat.S_ISLNK(source.st_mode):
            link = os.readlink(location)
            target = os.path.abspath(os.path.join(snapshot, link))
            if (not blobs or os.path.isabs(link) or os.path.dirname(target) != blobs
                    or not re.fullmatch(r"(?:[a-f0-9]{40}|[a-f0-9]{64})", os.path.basename(target))
                    or target != os.fspath(Path(location).resolve(strict=True))):
                raise ValueError("Invalid model artifact link")
        selected = os.lstat(target)
        if not stat.S_ISREG(selected.st_mode):
            raise ValueError("Invalid model artifact")
        if name.endswith(".safetensors"):
            total += selected.st_size
        if inspect_file is not None:
            inspect_file(name, target, selected)
        add(name, link, *file_identity(source), *file_identity(selected))
        if file_identity(os.lstat(location)) != file_identity(source) or file_identity(os.lstat(target)) != file_identity(selected):
            raise ValueError("Changed model artifact")
    if not total or file_identity(root) != file_identity(os.lstat(snapshot)):
        raise ValueError("Changed model inventory")
    return digest.hexdigest()
