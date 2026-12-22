#!/usr/bin/env python3
"""Exact, no-link inventory verification and restore for zeroOS data backups."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import stat
import secrets
import re
import datetime
import tempfile
import sys
import unicodedata
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Callable, Dict, Mapping, Optional, Sequence, Tuple


SCHEMA_VERSION = "2"
CONTROL_FILES = frozenset(("BACKUP-INFO.txt", "MANIFEST.sha256"))
REQUIRED_DIRECTORIES = (
    "assets",
    "biovault",
    "coding",
    "continuity",
    "conversations",
    "deployment",
    "knowledge",
    "library",
    "memory",
    "permissions",
    "projects",
)
REQUIRED_JSON = ("ZeroOS/conversations/admin.json", "ZeroOS/memory/memories.json")
REQUIRED_FILES = (
    "ZeroOS/.zeroos-root",
    "ZeroOS/.zeroos-root.json",
    *REQUIRED_JSON,
)
EXCLUSION_RECEIPT = "BACKUP-EXCLUSIONS.json"
EXCLUSION_CLASSES = frozenset(("personal-staging", "health-staging", "desktop-metadata", "models", "node_modules", "runtime"))
LIFECYCLE_MARKER = ".zeroos/last-session.json"
# 69191: optional Runtime settings, captured next to config.json in a configuration Backup only.
RUNTIME_PREFERENCES = ".zeroos/runtime-preferences.json"
MANIFEST_LIMIT = 16 * 1024 * 1024
CHUNK_SIZE = 1024 * 1024


class InventoryError(RuntimeError):
    pass


@dataclass(frozen=True)
class Identity:
    device: int
    inode: int
    mode: int
    links: int
    size: int
    modified_ns: int
    changed_ns: int

    @classmethod
    def from_stat(cls, item: os.stat_result) -> "Identity":
        return cls(
            item.st_dev,
            item.st_ino,
            item.st_mode,
            item.st_nlink,
            item.st_size,
            item.st_mtime_ns,
            item.st_ctime_ns,
        )


@dataclass(frozen=True)
class Scan:
    directories: Tuple[str, ...]
    files: Tuple[str, ...]
    identities: Mapping[str, Identity]


@dataclass(frozen=True)
class Inventory:
    backup: Path
    include_runtime: bool
    manifest: Mapping[str, str]
    payload_directories: Tuple[str, ...]
    payload_files: Tuple[str, ...]
    identities: Mapping[str, Identity]


@dataclass(frozen=True)
class OutputReceipt:
    path: Path
    device: int
    inode: int
    payload_device: int
    payload_inode: int


def _fail(message: str) -> None:
    raise InventoryError(message)


def excluded_data_tree(relative: str, is_directory: bool) -> bool:
    parts = relative.split("/")
    return ("node_modules" in parts[:-1] or (is_directory and parts[-1] == "node_modules")
            or (parts[0].lower() == "models" and (is_directory or len(parts) > 1)))


def _root_fd(path: Path) -> int:
    try:
        before = os.lstat(path)
        if not stat.S_ISDIR(before.st_mode) or stat.S_ISLNK(before.st_mode):
            _fail(f"backup root is not a real directory: {path}")
        descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        after = os.fstat(descriptor)
        if Identity.from_stat(before) != Identity.from_stat(after):
            os.close(descriptor)
            _fail("backup root changed while it was opened")
        return descriptor
    except OSError as error:
        _fail(f"cannot open backup root safely: {error}")
    raise AssertionError("unreachable")


def _output_path_text(path: Path) -> str:
    value = str(path)
    if not value or any(ord(character) < 32 or ord(character) == 127 for character in value):
        _fail("backup output path contains an unsupported control character")
    return value


def _protected_root(path: Path, label: str) -> Path:
    canonical = Path(os.path.realpath(_output_path_text(path)))
    try:
        item = os.lstat(canonical)
    except OSError as error:
        _fail(f"cannot resolve {label} root: {error}")
    if not stat.S_ISDIR(item.st_mode) or stat.S_ISLNK(item.st_mode):
        _fail(f"{label} root is not a real directory: {canonical}")
    return canonical


def _contains(root: Path, candidate: Path) -> bool:
    try:
        return os.path.commonpath((str(root), str(candidate))) == str(root)
    except ValueError:
        return False


def _contained_by_existing_identity(root: Path, candidate: Path) -> bool:
    probe = candidate
    while not os.path.lexists(probe):
        parent = probe.parent
        if parent == probe:
            return False
        probe = parent
    if not os.path.exists(probe):
        return False
    current = Path(os.path.realpath(probe))
    while True:
        try:
            if os.path.samefile(current, root):
                return True
        except OSError:
            return False
        if current.parent == current:
            return False
        current = current.parent


def resolve_prospective_output(requested: Path, data_root: Path, source_root: Path) -> Path:
    raw = os.path.expanduser(_output_path_text(requested))
    absolute = raw if os.path.isabs(raw) else os.path.join(os.getcwd(), raw)
    if os.path.lexists(absolute):
        _fail(f"output already exists, including links: {absolute}")

    # Reject a dangling link in any existing lexical ancestor instead of
    # treating its unresolved target as a directory that may be created.
    prefix = os.path.sep
    for component in Path(absolute).parts[1:]:
        prefix = os.path.join(prefix, component)
        if os.path.lexists(prefix) and os.path.islink(prefix) and not os.path.exists(prefix):
            _fail(f"output has a dangling symlink ancestor: {prefix}")

    canonical = Path(os.path.realpath(absolute))
    _output_path_text(canonical)
    if os.path.lexists(canonical):
        _fail(f"canonical output already exists, including links: {canonical}")
    protected = (
        (_protected_root(data_root, "data"), "data root"),
        (_protected_root(source_root, "source"), "source checkout"),
    )
    for root, label in protected:
        if _contains(root, canonical) or _contained_by_existing_identity(root, canonical):
            _fail(f"output resolves inside protected {label}: {canonical}")
    return canonical


def _ancestor_identity(item: os.stat_result) -> Tuple[int, int, int]:
    # An ancestor is the same directory while its device, inode and mode (type and
    # permission bits) stay the same. Unrelated entries created or removed in a
    # shared parent such as /private/tmp change only its nlink, size, mtime and ctime.
    return (item.st_dev, item.st_ino, item.st_mode)


def _open_absolute_directory(path: Path, create_missing: bool = False, *, identify=_ancestor_identity) -> int:
    if not path.is_absolute():
        _fail(f"expected an absolute directory: {path}")
    current = os.open(os.path.sep, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for component in path.parts[1:]:
            if component in ("", ".", ".."):
                _fail(f"noncanonical output component: {component!r}")
            try:
                item = os.stat(component, dir_fd=current, follow_symlinks=False)
            except FileNotFoundError:
                if not create_missing:
                    raise
                os.mkdir(component, mode=0o700, dir_fd=current)
                item = os.stat(component, dir_fd=current, follow_symlinks=False)
            if not stat.S_ISDIR(item.st_mode) or stat.S_ISLNK(item.st_mode):
                _fail(f"output ancestor is not a real directory: {component}")
            child = os.open(component, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=current)
            if identify(os.fstat(child)) != identify(item):
                os.close(child)
                _fail(f"output ancestor changed while opening: {component}")
            os.close(current)
            current = child
        result = current
        current = -1
        return result
    finally:
        if current >= 0:
            os.close(current)


def prepare_output(requested: Path, data_root: Path, source_root: Path, expected_parent: Optional[Tuple[int, int]] = None) -> OutputReceipt:
    canonical = resolve_prospective_output(requested, data_root, source_root)
    parent = canonical.parent
    name = canonical.name
    if not name or name in (".", ".."):
        _fail("backup output needs a final directory name")
    parent_fd = _open_absolute_directory(parent, create_missing=expected_parent is None)
    output_fd = -1
    created_identity: Optional[Tuple[int, int]] = None
    try:
        parent_info = os.fstat(parent_fd)
        if expected_parent is not None and (parent_info.st_dev, parent_info.st_ino) != expected_parent:
            _fail('selected backup folder changed before reservation')
        try:
            os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            _fail(f"output appeared before creation: {canonical}")
        os.mkdir(name, mode=0o700, dir_fd=parent_fd)
        output_item = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
        created_identity = (output_item.st_dev, output_item.st_ino)
        output_fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent_fd)
        if Identity.from_stat(os.fstat(output_fd)) != Identity.from_stat(output_item):
            _fail("created output changed while opening")
        os.mkdir("ZeroOS", mode=0o700, dir_fd=output_fd)
        payload_item = os.stat("ZeroOS", dir_fd=output_fd, follow_symlinks=False)
        payload_fd = os.open("ZeroOS", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=output_fd)
        try:
            if Identity.from_stat(os.fstat(payload_fd)) != Identity.from_stat(payload_item):
                _fail("created payload directory changed while opening")
        finally:
            os.close(payload_fd)
        output_item = os.fstat(output_fd)
        return OutputReceipt(
            canonical,
            output_item.st_dev,
            output_item.st_ino,
            payload_item.st_dev,
            payload_item.st_ino,
        )
    except BaseException:
        # Best-effort cleanup is restricted to the directory identity created
        # above. A replacement at the same path is deliberately left alone.
        cleanup_fd = output_fd
        opened_for_cleanup = False
        try:
            if created_identity is not None:
                current = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
                if (current.st_dev, current.st_ino) == created_identity:
                    if cleanup_fd < 0:
                        cleanup_fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent_fd)
                        opened_for_cleanup = True
                    if (os.fstat(cleanup_fd).st_dev, os.fstat(cleanup_fd).st_ino) == created_identity:
                        _clear_owned_directory(cleanup_fd)
                        current = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
                        if (current.st_dev, current.st_ino) == created_identity:
                            os.rmdir(name, dir_fd=parent_fd)
        except (InventoryError, OSError):
            pass
        finally:
            if opened_for_cleanup and cleanup_fd >= 0:
                os.close(cleanup_fd)
        raise
    finally:
        if output_fd >= 0:
            os.close(output_fd)
        os.close(parent_fd)


def assert_output(receipt: OutputReceipt) -> None:
    if Path(os.path.realpath(receipt.path)) != receipt.path:
        _fail("created output no longer resolves to its validated path")
    output_fd = _open_absolute_directory(receipt.path)
    try:
        output_item = os.fstat(output_fd)
        if (output_item.st_dev, output_item.st_ino) != (receipt.device, receipt.inode):
            _fail("created output identity changed")
        payload_item = os.stat("ZeroOS", dir_fd=output_fd, follow_symlinks=False)
        if not stat.S_ISDIR(payload_item.st_mode) or stat.S_ISLNK(payload_item.st_mode):
            _fail("created payload directory is no longer a real directory")
        if (payload_item.st_dev, payload_item.st_ino) != (receipt.payload_device, receipt.payload_inode):
            _fail("created payload directory identity changed")
    except OSError as error:
        _fail(f"cannot confirm created output identity: {error}")
    finally:
        os.close(output_fd)


def _clear_owned_directory(directory_fd: int) -> None:
    for name in os.listdir(directory_fd):
        item = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
        if stat.S_ISDIR(item.st_mode):
            child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory_fd)
            try:
                if Identity.from_stat(os.fstat(child)) != Identity.from_stat(item):
                    _fail(f"owned output child changed while opening: {name}")
                _clear_owned_directory(child)
            finally:
                os.close(child)
            current = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
            if (current.st_dev, current.st_ino) != (item.st_dev, item.st_ino):
                _fail(f"owned output child identity changed before removal: {name}")
            os.rmdir(name, dir_fd=directory_fd)
        else:
            os.unlink(name, dir_fd=directory_fd)


def cleanup_output(receipt: OutputReceipt) -> None:
    assert_output(receipt)
    parent_fd = _open_absolute_directory(receipt.path.parent)
    output_fd = -1
    try:
        item = os.stat(receipt.path.name, dir_fd=parent_fd, follow_symlinks=False)
        if (item.st_dev, item.st_ino) != (receipt.device, receipt.inode):
            _fail("refusing cleanup because output identity changed")
        output_fd = os.open(receipt.path.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent_fd)
        if (os.fstat(output_fd).st_dev, os.fstat(output_fd).st_ino) != (receipt.device, receipt.inode):
            _fail("refusing cleanup because output changed while opening")
        _clear_owned_directory(output_fd)
        current = os.stat(receipt.path.name, dir_fd=parent_fd, follow_symlinks=False)
        if (current.st_dev, current.st_ino) != (receipt.device, receipt.inode):
            _fail("refusing cleanup because output identity changed before removal")
        os.rmdir(receipt.path.name, dir_fd=parent_fd)
    except OSError as error:
        _fail(f"could not safely clean owned output: {error}")
    finally:
        if output_fd >= 0:
            os.close(output_fd)
        os.close(parent_fd)


def _receipt(arguments: argparse.Namespace) -> OutputReceipt:
    return OutputReceipt(
        Path(arguments.path),
        arguments.device,
        arguments.inode,
        arguments.payload_device,
        arguments.payload_inode,
    )


def _canonical_component(name: str) -> None:
    try:
        name.encode("utf-8")
    except UnicodeEncodeError:
        _fail(f"backup name is not valid UTF-8: {name!r}")
    if not name or name in (".", "..") or "/" in name or "\\" in name:
        _fail(f"noncanonical backup name: {name!r}")
    if name != name.strip() or unicodedata.normalize("NFC", name) != name:
        _fail(f"noncanonical backup name: {name!r}")
    if any(ord(character) < 32 or ord(character) == 127 for character in name):
        _fail(f"control character in backup name: {name!r}")


def _canonical_relative(value: str) -> Tuple[str, ...]:
    if not value or value.startswith("/") or "\\" in value or value != value.strip():
        _fail(f"noncanonical manifest path: {value!r}")
    pure = PurePosixPath(value)
    parts = pure.parts
    if not parts or any(part in ("", ".", "..") for part in parts):
        _fail(f"unsafe manifest path: {value!r}")
    for part in parts:
        _canonical_component(part)
    if "/".join(parts) != value:
        _fail(f"noncanonical manifest path: {value!r}")
    return parts


def _collision_key(relative: str) -> str:
    return "/".join(unicodedata.normalize("NFC", part).casefold() for part in relative.split("/"))


def _scan(path: Path, check_path: Optional[Callable[[str], None]] = None) -> Scan:
    root = _root_fd(path)
    directories = []
    files = []
    identities: Dict[str, Identity] = {}
    collision_paths: Dict[str, str] = {}

    def visit(directory_fd: int, prefix: Tuple[str, ...]) -> None:
        try:
            if check_path is None:
                names = os.listdir(directory_fd)
            else:
                names = []
                with os.scandir(directory_fd) as entries:
                    for entry in entries:
                        _canonical_component(entry.name)
                        check_path('/'.join(prefix + (entry.name,)))
                        names.append(entry.name)
        except OSError as error:
            _fail(f"cannot enumerate backup directory: {error}")
        for name in names:
            _canonical_component(name)
        names.sort(key=lambda item: item.encode("utf-8"))
        for name in names:
            parts = prefix + (name,)
            relative = "/".join(parts)
            key = _collision_key(relative)
            previous = collision_paths.get(key)
            if previous is not None and previous != relative:
                _fail(f"ambiguous normalized or case-folded paths: {previous!r} and {relative!r}")
            collision_paths[key] = relative
            try:
                item = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
            except OSError as error:
                _fail(f"cannot inspect {relative!r}: {error}")
            identity = Identity.from_stat(item)
            identities[relative] = identity
            if stat.S_ISDIR(item.st_mode):
                directories.append(relative)
                try:
                    child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory_fd)
                except OSError as error:
                    _fail(f"cannot open directory {relative!r} without following links: {error}")
                try:
                    if Identity.from_stat(os.fstat(child)) != identity:
                        _fail(f"directory changed while it was opened: {relative}")
                    visit(child, parts)
                finally:
                    os.close(child)
            elif stat.S_ISREG(item.st_mode):
                if item.st_nlink != 1:
                    _fail(f"hard-linked files are not supported: {relative}")
                files.append(relative)
            elif stat.S_ISLNK(item.st_mode):
                _fail(f"symbolic links are not supported: {relative}")
            else:
                _fail(f"unsupported filesystem object: {relative}")

    try:
        visit(root, ())
    finally:
        os.close(root)
    return Scan(tuple(directories), tuple(files), identities)


def _open_relative(root_fd: int, relative: str, flags: int = os.O_RDONLY) -> int:
    parts = _canonical_relative(relative)
    current = os.dup(root_fd)
    try:
        for part in parts[:-1]:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=current)
            os.close(current)
            current = child
        result = os.open(parts[-1], flags | os.O_NOFOLLOW, dir_fd=current)
        return result
    finally:
        os.close(current)


def _read_regular(root_fd: int, relative: str, expected: Optional[Identity] = None, limit: Optional[int] = None) -> bytes:
    try:
        descriptor = _open_relative(root_fd, relative)
    except OSError as error:
        _fail(f"cannot open {relative!r} without following links: {error}")
    try:
        before = Identity.from_stat(os.fstat(descriptor))
        if not stat.S_ISREG(before.mode) or before.links != 1:
            _fail(f"expected one regular file: {relative}")
        if expected is not None and before != expected:
            _fail(f"file changed before reading: {relative}")
        if limit is not None and before.size > limit:
            _fail(f"control file exceeds its bounded size: {relative}")
        chunks = []
        remaining = before.size
        while remaining:
            chunk = os.read(descriptor, min(CHUNK_SIZE, remaining))
            if not chunk:
                _fail(f"file ended while reading: {relative}")
            chunks.append(chunk)
            remaining -= len(chunk)
        if os.read(descriptor, 1):
            _fail(f"file grew while reading: {relative}")
        after = Identity.from_stat(os.fstat(descriptor))
        if after != before:
            _fail(f"file changed while reading: {relative}")
        return b"".join(chunks)
    finally:
        os.close(descriptor)


def _parse_info(root_fd: int, scan: Scan) -> Tuple[bool, bool]:
    identity = scan.identities.get("BACKUP-INFO.txt")
    if identity is None:
        _fail("backup is missing BACKUP-INFO.txt")
    try:
        lines = _read_regular(root_fd, "BACKUP-INFO.txt", identity, MANIFEST_LIMIT).decode("utf-8").splitlines()
    except UnicodeDecodeError:
        _fail("BACKUP-INFO.txt is not valid UTF-8")
    if not lines or lines[0] != "zeroOS data backup":
        _fail("invalid backup metadata header")
    values: Dict[str, str] = {}
    for line in lines[1:]:
        if "=" not in line:
            _fail("invalid backup metadata entry")
        key, value = line.split("=", 1)
        if not key or key in values:
            _fail(f"duplicate or empty backup metadata key: {key!r}")
        values[key] = value
    if values.get("backupSchemaVersion") not in (SCHEMA_VERSION, "3", "4"):
        _fail(f"unsupported backup schema version: {values.get('backupSchemaVersion', 'missing')}")
    if values.get("scope") != "ZeroOS":
        _fail("backup scope is not ZeroOS")
    if values.get("includedRuntime") not in ("0", "1"):
        _fail("backup metadata has invalid includedRuntime")
    if values.get("runtimeExcludedByDefault") != "1" or values.get("modelsExcluded") != "1":
        _fail("backup metadata does not preserve runtime/model exclusions")
    if values.get("sourceCheckoutExcluded") != "1" or values.get("lifecycleMarkerExcluded") != "1":
        _fail("backup metadata does not preserve source/lifecycle exclusions")
    configuration = values["backupSchemaVersion"] == "4"
    if configuration:
        expected = {"backupSchemaVersion", "scope", "createdAt", "dataRoot", "captureMode", "includedRuntime", "runtimeExcludedByDefault", "modelsExcluded", "sourceCheckoutExcluded", "lifecycleMarkerExcluded", "excludedPaths", "includedConfiguration", "contentLayoutVersion"}
        if set(values) != expected or values["includedRuntime"] != "0" or values.get("includedConfiguration") != "1" or values.get("contentLayoutVersion") not in ("1", "2"):
            _fail("invalid configuration-only backup metadata")
    elif "includedConfiguration" in values or "contentLayoutVersion" in values:
        _fail("forward configuration metadata requires schema4")
    return values["includedRuntime"] == "1", configuration


def describe_exclusions(staging: Path, configuration: Optional[Path]) -> str:
    root = _root_fd(staging)
    try:
        try:
            observed = os.stat(EXCLUSION_RECEIPT, dir_fd=root, follow_symlinks=False)
        except FileNotFoundError:
            counts = {}
            recorded = False  # Predecessor captures have no measured counts.
        else:
            try:
                counts = json.loads(_read_regular(root, EXCLUSION_RECEIPT, Identity.from_stat(observed), 2048))
            except ValueError:
                _fail("invalid staged backup exclusion receipt")
            if (not isinstance(counts, dict) or counts.keys() - EXCLUSION_CLASSES or
                    any(type(value) is not int or not 0 < value <= 2**53 - 1 for value in counts.values())):
                _fail("invalid staged backup exclusion counts")
            recorded = True
    finally:
        os.close(root)

    def visit(directory: int, top_level: bool) -> None:
        # These are the filters for the optional local configuration copy.
        with os.scandir(directory) as entries:
            for entry in entries:
                is_directory = entry.is_dir(follow_symlinks=False)
                exclusion = None
                if entry.name == ".DS_Store":
                    exclusion = "desktop-metadata"
                elif top_level and entry.name == "last-session.json":
                    exclusion = "lifecycle-marker"
                elif is_directory and entry.name in ("node_modules", "runtime"):
                    exclusion = entry.name
                if exclusion:
                    counts[exclusion] = counts.get(exclusion, 0) + 1
                elif is_directory:
                    child = os.open(entry.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
                    try:
                        visit(child, False)
                    finally:
                        os.close(child)

    if configuration is not None:
        directory = _root_fd(configuration)
        try:
            visit(directory, True)
        finally:
            os.close(directory)
    entries = [f"{key}:{counts[key]}" for key in sorted(counts)]
    if not recorded:
        entries.insert(0, "capture-counts-unavailable")
    return ";".join(entries) if entries else "none"


def _validated_admin_absence(root: Path) -> bool:
    """Only the full versioned layout2 inventory may attest this one absence."""
    if os.path.lexists(root / "ZeroOS/conversations/admin.json"):
        return False
    try:
        from content_layout import read_layout, validate_inventory
        if read_layout(root / "ZeroOS")['layoutVersion'] != 2:
            return False
        # Legacy inventories still require Admin. New format validates the exact
        # absence row, Identity/descriptor binding and complete object inventory.
        validate_inventory(root / "ZeroOS")
        return True
    except (ValueError, KeyError, OSError) as error:
        _fail(f'Admin absence inventory refused: {error}')


def _validate_policy(scan: Scan, include_runtime: bool, manifest_required: bool, include_configuration: bool = False, allow_absent_admin: bool = False) -> Tuple[Tuple[str, ...], Tuple[str, ...]]:
    top_level = {path for path in scan.identities if "/" not in path}
    expected_top = {"ZeroOS", "BACKUP-INFO.txt"}
    if manifest_required:
        expected_top.add("MANIFEST.sha256")
    if include_runtime or include_configuration:
        expected_top.add(".zeroos")
    if top_level != expected_top:
        extra = sorted(top_level - expected_top)
        missing = sorted(expected_top - top_level)
        _fail(f"unexpected backup top-level inventory (extra={extra}, missing={missing})")
    if "ZeroOS" not in scan.directories:
        _fail("backup is missing the ZeroOS directory")
    if (include_runtime or include_configuration) != (".zeroos" in scan.directories):
        _fail("runtime directory presence disagrees with backup metadata")
    for control in (CONTROL_FILES if manifest_required else frozenset(("BACKUP-INFO.txt",))):
        identity = scan.identities.get(control)
        if identity is None or not stat.S_ISREG(identity.mode) or identity.links != 1:
            _fail(f"invalid backup control file: {control}")

    payload_directories = tuple(path for path in scan.directories if path == "ZeroOS" or path.startswith("ZeroOS/") or path == ".zeroos" or path.startswith(".zeroos/"))
    payload_files = tuple(path for path in scan.files if path.startswith("ZeroOS/") or path.startswith(".zeroos/"))
    if include_configuration and ".zeroos/config.json" not in payload_files:
        _fail("configuration-only backup is missing its selected config")
    if include_configuration and scan.identities[".zeroos/config.json"].size > 8192:
        _fail("configuration-only backup config exceeds its size limit")
    if include_configuration and RUNTIME_PREFERENCES in scan.identities and scan.identities[RUNTIME_PREFERENCES].size > 4096:
        _fail("configuration-only backup runtime settings exceed their size limit")
    for relative in payload_directories + payload_files:
        data_path = relative.removeprefix("ZeroOS/")
        if excluded_data_tree(data_path, stat.S_ISDIR(scan.identities[relative].mode)):
            _fail(f"forbidden dependency/model directory in backup: {relative}")
        if data_path == "biovault/.health-staging" or data_path.startswith("biovault/.health-staging/") or (
                data_path.startswith("biovault/.health-current-") and data_path.endswith(".tmp")):
            _fail("unpublished Health staging in backup")
        if include_configuration and relative.startswith(".zeroos") and relative not in (".zeroos", ".zeroos/config.json", RUNTIME_PREFERENCES):
            _fail("configuration-only backup contains unexpected local state")
        if not include_runtime and (relative == "ZeroOS/runtime" or relative.startswith("ZeroOS/runtime/") or (relative.startswith(".zeroos") and not include_configuration)):
            _fail(f"runtime state in a default backup: {relative}")
        if relative == LIFECYCLE_MARKER:
            _fail("lifecycle clean-session marker must not be backed up or restored")
        if relative.endswith("/.DS_Store") or relative == "ZeroOS/.DS_Store" or relative == ".zeroos/.DS_Store":
            _fail(f"forbidden metadata file in backup: {relative}")
    for directory in REQUIRED_DIRECTORIES:
        if f"ZeroOS/{directory}" not in payload_directories:
            _fail(f"backup is missing ZeroOS/{directory}")
    for required in REQUIRED_FILES:
        if allow_absent_admin and required == "ZeroOS/conversations/admin.json":
            continue
        if required not in payload_files:
            _fail(f"backup is missing required file: {required}")
    return payload_directories, payload_files


def _parse_manifest(root_fd: int, scan: Scan) -> Mapping[str, str]:
    identity = scan.identities.get("MANIFEST.sha256")
    if identity is None:
        _fail("backup is missing MANIFEST.sha256")
    try:
        text = _read_regular(root_fd, "MANIFEST.sha256", identity, MANIFEST_LIMIT).decode("utf-8")
    except UnicodeDecodeError:
        _fail("manifest is not valid UTF-8")
    if "\r" in text:
        _fail("manifest must use canonical LF line endings")
    if not text or not text.endswith("\n"):
        _fail("manifest must be nonempty and newline-terminated")
    manifest: Dict[str, str] = {}
    collisions: Dict[str, str] = {}
    prior: Optional[str] = None
    for line_number, line in enumerate(text.splitlines(), 1):
        if len(line) < 67 or line[64:66] != "  ":
            _fail(f"invalid manifest entry on line {line_number}")
        digest, relative = line[:64], line[66:]
        if len(digest) != 64 or any(character not in "0123456789abcdef" for character in digest):
            _fail(f"invalid manifest digest on line {line_number}")
        parts = _canonical_relative(relative)
        if parts[0] not in ("ZeroOS", ".zeroos") or len(parts) < 2:
            _fail(f"manifest path is outside payload roots on line {line_number}")
        if relative in manifest:
            _fail(f"duplicate manifest path on line {line_number}")
        key = _collision_key(relative)
        if key in collisions and collisions[key] != relative:
            _fail(f"ambiguous manifest paths: {collisions[key]!r} and {relative!r}")
        if prior is not None and relative.encode("utf-8") <= prior.encode("utf-8"):
            _fail("manifest paths are not in unique bytewise order")
        manifest[relative] = digest
        collisions[key] = relative
        prior = relative
    return manifest


def _hash_regular(root_fd: int, relative: str, expected: Identity) -> str:
    try:
        descriptor = _open_relative(root_fd, relative)
    except OSError as error:
        _fail(f"cannot open payload without following links ({relative}): {error}")
    digest = hashlib.sha256()
    try:
        before = Identity.from_stat(os.fstat(descriptor))
        if before != expected or not stat.S_ISREG(before.mode) or before.links != 1:
            _fail(f"payload changed before hashing: {relative}")
        while True:
            chunk = os.read(descriptor, CHUNK_SIZE)
            if not chunk:
                break
            digest.update(chunk)
        if Identity.from_stat(os.fstat(descriptor)) != before:
            _fail(f"payload changed while hashing: {relative}")
    finally:
        os.close(descriptor)
    return digest.hexdigest()


def _same_scan(expected: Scan, actual: Scan) -> None:
    if expected.directories != actual.directories or expected.files != actual.files or expected.identities != actual.identities:
        _fail("backup inventory changed during verification or restore")


def _validate_json(root: Path, files: Sequence[str], identities: Mapping[str, Identity]) -> int:
    allow_absent_admin = _validated_admin_absence(root)
    root_fd = _root_fd(root)
    validated = 0
    try:
        for relative in files:
            if not relative.endswith(".json"):
                continue
            try:
                json.loads(_read_regular(root_fd, relative, identities[relative]).decode("utf-8"))
            except UnicodeDecodeError:
                _fail(f"JSON file is not valid UTF-8: {relative}")
            except json.JSONDecodeError as error:
                _fail(f"invalid JSON file {relative}: {error}")
            validated += 1
        for relative in REQUIRED_JSON:
            if allow_absent_admin and relative == "ZeroOS/conversations/admin.json":
                continue
            if relative not in files:
                _fail(f"missing required backup store: {relative.removeprefix('ZeroOS/')}")
    finally:
        os.close(root_fd)
    return validated


def verify_backup(backup: Path, validate_json: bool = True) -> Tuple[Inventory, int]:
    backup = Path(backup)
    initial = _scan(backup)
    root_fd = _root_fd(backup)
    try:
        include_runtime, include_configuration = _parse_info(root_fd, initial)
        payload_directories, payload_files = _validate_policy(initial, include_runtime, True, include_configuration, _validated_admin_absence(backup))
        manifest = _parse_manifest(root_fd, initial)
        if set(manifest) != set(payload_files):
            extra = sorted(set(payload_files) - set(manifest))
            missing = sorted(set(manifest) - set(payload_files))
            _fail(f"manifest is not an exact payload inventory (unlisted={extra}, missing={missing})")
        for relative in payload_files:
            actual = _hash_regular(root_fd, relative, initial.identities[relative])
            if actual != manifest[relative]:
                _fail(f"payload digest mismatch: {relative}")
    finally:
        os.close(root_fd)
    try:
        from content_layout import read_layout, validate_inventory
        info = dict(line.split('=', 1) for line in (backup/'BACKUP-INFO.txt').read_text().splitlines()[1:])
        layout = read_layout(backup/'ZeroOS')
        if (info['backupSchemaVersion'] == '4' and info.get('contentLayoutVersion') != str(layout['layoutVersion'])) or (info['backupSchemaVersion'] != '4' and info['backupSchemaVersion'] != ('3' if layout['layoutVersion']==2 else '2')):
            _fail('backup schema/layout mismatch')
        if layout['layoutVersion']==2:validate_inventory(backup/'ZeroOS')
    except (ValueError, KeyError, OSError) as error:
        _fail(f'content layout verification refused: {error}')
    validated_json = _validate_json(backup, payload_files, initial.identities) if validate_json else 0
    _same_scan(initial, _scan(backup))
    return (
        Inventory(backup, include_runtime, dict(manifest), payload_directories, payload_files, dict(initial.identities)),
        validated_json,
    )


def create_manifest(backup: Path) -> Inventory:
    backup = Path(backup)
    initial = _scan(backup)
    if "MANIFEST.sha256" in initial.identities:
        _fail("refusing to replace an existing manifest")
    root_fd = _root_fd(backup)
    try:
        include_runtime, include_configuration = _parse_info(root_fd, initial)
        payload_directories, payload_files = _validate_policy(initial, include_runtime, False, include_configuration, _validated_admin_absence(backup))
        manifest = {relative: _hash_regular(root_fd, relative, initial.identities[relative]) for relative in payload_files}
        body = "".join(f"{manifest[relative]}  {relative}\n" for relative in sorted(manifest, key=lambda item: item.encode("utf-8"))).encode("utf-8")
        descriptor = os.open("MANIFEST.sha256", os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=root_fd)
        try:
            view = memoryview(body)
            while view:
                written = os.write(descriptor, view)
                if written <= 0:
                    _fail("failed to write backup manifest")
                view = view[written:]
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
        os.fsync(root_fd)
    finally:
        os.close(root_fd)
    return verify_backup(backup, validate_json=False)[0]


def _object_id(item: os.stat_result) -> str:
    return f"{item.st_dev}:{item.st_ino}"


def _clear_restore(path: Path, root_id: str, owned: Mapping[str, str], *, check=None) -> None:
    """Revalidate ownership after claiming each entry, before deleting it."""
    parent = _open_absolute_directory(path.parent)
    claim_name = ".zeroos-restore-cleanup-" + secrets.token_hex(12)
    claim = -1
    sequence = 0

    def verify(item: os.stat_result, expected: Optional[str]) -> None:
        if _object_id(item) != expected or not (stat.S_ISDIR(item.st_mode) or stat.S_ISREG(item.st_mode)):
            _fail("temporary restore custody changed; retaining unverified output")

    def visit(directory: int, name: str, relative: str, expected: Optional[str], remove: bool) -> None:
        nonlocal sequence
        original = os.stat(name, dir_fd=directory, follow_symlinks=False)
        verify(original, expected)
        if check is not None:
            check(relative, original, False)
        current_directory, current_name = directory, name
        if remove:
            sequence += 1
            current_directory, current_name = claim, str(sequence)
            # The destination is a fresh name inside our private, 0700 work area.
            os.rename(name, current_name, src_dir_fd=directory, dst_dir_fd=claim)
        try:
            item = os.stat(current_name, dir_fd=current_directory, follow_symlinks=False)
            verify(item, expected)
            if check is not None:
                check(relative, item, remove)
            if stat.S_ISDIR(item.st_mode):
                child = os.open(current_name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=current_directory)
                try:
                    verify(os.fstat(child), expected)
                    for entry in os.listdir(child):
                        key = relative + "/" + entry if relative else entry
                        visit(child, entry, key, owned.get(key), remove)
                finally:
                    os.close(child)
                if remove:
                    os.rmdir(current_name, dir_fd=claim)
            elif remove:
                os.unlink(current_name, dir_fd=claim)
        except BaseException:
            if remove:
                # Never overwrite another object at the old name on a raced return.
                _rename_restore_exclusive(claim, current_name, directory, name)
            raise

    try:
        # A prior substitution or unknown entry leaves the whole tree in place.
        visit(parent, path.name, "", root_id, False)
        os.mkdir(claim_name, 0o700, dir_fd=parent)
        claim = os.open(claim_name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        visit(parent, path.name, "", root_id, True)
    finally:
        try:
            if claim >= 0:
                if os.listdir(claim):
                    _fail(f"temporary restore cleanup interrupted; protected entries retained in {path.parent / claim_name}")
                if _object_id(os.stat(claim_name, dir_fd=parent, follow_symlinks=False)) == _object_id(os.fstat(claim)):
                    os.rmdir(claim_name, dir_fd=parent)
        finally:
            if claim >= 0:
                os.close(claim)
            os.close(parent)


def _rename_restore_exclusive(source: int, old: str, destination: int, new: str) -> None:
    # Same no-replace semantics as restore promotion, relative to pinned directories.
    import ctypes
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform == "darwin":
        rename, flag = libc.renameatx_np, 4  # RENAME_EXCL
    elif sys.platform.startswith("linux") and hasattr(libc, "renameat2"):
        rename, flag = libc.renameat2, 1  # RENAME_NOREPLACE
    else:
        _fail("platform cannot exclusively publish a temporary restore entry")
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    if rename(source, os.fsencode(old), destination, os.fsencode(new), flag):
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))


def _new_restore_directory(parent: int, name: str) -> int:
    # Open the fresh private inode before exposing its caller-visible name.
    private = ".zeroos-restore-new-" + secrets.token_hex(12)
    os.mkdir(private, 0o700, dir_fd=parent)
    child = os.open(private, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    try:
        _rename_restore_exclusive(parent, private, parent, name)
    except BaseException:
        try:
            if _object_id(os.stat(private, dir_fd=parent, follow_symlinks=False)) == _object_id(os.fstat(child)):
                os.rmdir(private, dir_fd=parent)
        finally:
            os.close(child)
        raise
    return child


def _mkdir_relative(root_fd: int, relative: str, owned: Dict[str, str]) -> None:
    parts = _canonical_relative(relative)
    parent = "/".join(parts[:-1])
    directory = _open_relative(root_fd, parent, os.O_RDONLY | os.O_DIRECTORY) if parent else os.dup(root_fd)
    try:
        if _object_id(os.fstat(directory)) != owned[parent]:
            _fail("temporary restore parent changed before directory creation")
        child = _new_restore_directory(directory, parts[-1])
        try:
            owned[relative] = _object_id(os.fstat(child))
        finally:
            os.close(child)
    finally:
        os.close(directory)


def _copy_file(source_fd: int, destination_fd: int, relative: str, expected: Identity, digest_text: str, after_open: Optional[Callable[[str], None]], owned: Dict[str, str]) -> None:
    source = _open_relative(source_fd, relative)
    try:
        before = Identity.from_stat(os.fstat(source))
        if before != expected or not stat.S_ISREG(before.mode) or before.links != 1:
            _fail(f"payload changed before copy: {relative}")
        if after_open is not None:
            after_open(relative)
        parent = "/".join(relative.split("/")[:-1])
        parent_fd = _open_relative(destination_fd, parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            if _object_id(os.fstat(parent_fd)) != owned[parent]:
                _fail("temporary restore parent changed before copying a file")
            target = os.open(relative.split("/")[-1], os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent_fd)
        finally:
            os.close(parent_fd)
        digest = hashlib.sha256()
        try:
            owned[relative] = _object_id(os.fstat(target))
            while True:
                chunk = os.read(source, CHUNK_SIZE)
                if not chunk:
                    break
                digest.update(chunk)
                view = memoryview(chunk)
                while view:
                    written = os.write(target, view)
                    if written <= 0:
                        _fail(f"failed to copy payload: {relative}")
                    view = view[written:]
            os.fsync(target)
        finally:
            os.close(target)
        if Identity.from_stat(os.fstat(source)) != before:
            _fail(f"payload changed during copy: {relative}")
        if digest.hexdigest() != digest_text:
            _fail(f"payload digest changed during copy: {relative}")
    finally:
        os.close(source)


def _verify_destination(destination: Path, inventory: Inventory, owned: Mapping[str, str]) -> int:
    scan = _scan(destination)
    if scan.directories != inventory.payload_directories or scan.files != inventory.payload_files:
        _fail("restored destination does not exactly match the verified inventory")
    if any(f"{item.device}:{item.inode}" != owned.get(name) for name, item in scan.identities.items()):
        _fail("temporary restore destination identity changed before verification")
    root_fd = _root_fd(destination)
    try:
        for relative in inventory.payload_files:
            if _hash_regular(root_fd, relative, scan.identities[relative]) != inventory.manifest[relative]:
                _fail(f"restored payload digest mismatch: {relative}")
    finally:
        os.close(root_fd)
    validated = _validate_json(destination, scan.files, scan.identities)
    _same_scan(scan, _scan(destination))
    return validated


def restore_backup(
    backup: Path,
    destination: Path,
    *,
    before_copy: Optional[Callable[[], None]] = None,
    after_source_open: Optional[Callable[[str], None]] = None,
    before_destination_verify: Optional[Callable[[], None]] = None,
    owned: Optional[Dict[str, str]] = None,
) -> Tuple[int, bool]:
    inventory, _ = verify_backup(Path(backup), validate_json=True)
    if before_copy is not None:
        before_copy()
    current = _scan(inventory.backup)
    expected_scan = Scan(
        tuple(path for path, identity in inventory.identities.items() if stat.S_ISDIR(identity.mode)),
        tuple(path for path, identity in inventory.identities.items() if stat.S_ISREG(identity.mode)),
        inventory.identities,
    )
    _same_scan(expected_scan, current)
    destination = Path(destination)
    try:
        os.lstat(destination)
    except FileNotFoundError:
        pass
    else:
        _fail(f"restore destination already exists: {destination}")

    # Canonicalize the existing parent once, leaving the new leaf exclusive.
    destination = destination.parent.resolve(strict=True) / destination.name
    if owned is None:
        owned = {}
    elif owned:
        _fail("fresh restore ownership map required")
    parent_fd = _open_absolute_directory(destination.parent)
    try:
        destination_fd = _new_restore_directory(parent_fd, destination.name)
    finally:
        os.close(parent_fd)
    owned[""] = _object_id(os.fstat(destination_fd))
    try:
        source_fd = _root_fd(inventory.backup)
        try:
            for relative in sorted(inventory.payload_directories, key=lambda item: (item.count("/"), item.encode("utf-8"))):
                _mkdir_relative(destination_fd, relative, owned)
            for relative in inventory.payload_files:
                _copy_file(source_fd, destination_fd, relative, inventory.identities[relative], inventory.manifest[relative], after_source_open, owned)
        finally:
            os.close(source_fd)
        _same_scan(expected_scan, _scan(inventory.backup))
        if before_destination_verify is not None:
            before_destination_verify()
        validated = _verify_destination(destination, inventory, owned)
        if _object_id(os.lstat(destination)) != owned[""]:
            _fail("temporary restore destination changed before qualification")
        return validated, inventory.include_runtime
    except BaseException:
        _clear_restore(destination, owned[""], owned)
        raise
    finally:
        os.close(destination_fd)


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)
    for command in ("create", "verify"):
        item = subparsers.add_parser(command)
        item.add_argument("backup", type=Path)
    exclusions = subparsers.add_parser("describe-exclusions")
    exclusions.add_argument("staging", type=Path)
    exclusions.add_argument("--configuration", type=Path)
    restore = subparsers.add_parser("restore")
    restore.add_argument("backup", type=Path)
    restore.add_argument("destination", type=Path)
    restore.add_argument("--custody-fd", type=int)
    for command in ("cleanup-restore-parent", "assert-qualified-restore"):
        item = subparsers.add_parser(command)
        item.add_argument("parent", type=Path)
        item.add_argument("identity")
        item.add_argument("--custody-fd", type=int, required=True)
    prepare = subparsers.add_parser("prepare-output")
    prepare.add_argument("requested", type=Path)
    prepare.add_argument("data_root", type=Path)
    prepare.add_argument("source_root", type=Path)
    prepare.add_argument("--expected-parent", nargs=2, type=int)
    for command in ("assert-output", "cleanup-output"):
        item = subparsers.add_parser(command)
        item.add_argument("path", type=Path)
        item.add_argument("device", type=int)
        item.add_argument("inode", type=int)
        item.add_argument("payload_device", type=int)
        item.add_argument("payload_inode", type=int)
    args = parser.parse_args(argv)
    try:
        if args.command == "describe-exclusions":
            print(describe_exclusions(args.staging, args.configuration))
        elif args.command == "prepare-output":
            expected_parent = tuple(args.expected_parent) if args.expected_parent is not None else None
            receipt = prepare_output(args.requested, args.data_root, args.source_root, expected_parent)
            print(
                "\t".join(
                    (
                        str(receipt.path),
                        str(receipt.device),
                        str(receipt.inode),
                        str(receipt.payload_device),
                        str(receipt.payload_inode),
                    )
                )
            )
        elif args.command == "assert-output":
            assert_output(_receipt(args))
            print("output_identity=confirmed")
        elif args.command in ("cleanup-restore-parent", "assert-qualified-restore"):
            parent = args.parent
            if (parent.parent != Path(tempfile.gettempdir()).resolve() or
                    not re.fullmatch(r"zeroos-restore-parent\.[A-Za-z0-9]{6}", parent.name)):
                _fail("invalid temporary restore reservation")
            item = os.lstat(parent)
            if not (stat.S_ISDIR(item.st_mode) and item.st_uid == os.getuid() and stat.S_IMODE(item.st_mode) == 0o700):
                _fail("temporary restore reservation custody changed")
            with os.fdopen(os.dup(args.custody_fd), "r") as handoff:
                handoff.seek(0)
                raw = handoff.read()
            # No completed copy means only an empty, still-owned reservation may be removed.
            lines = raw.splitlines()
            try:
                if len(lines) > 2:
                    raise ValueError("unexpected handoff")
                entries = json.loads(lines[0]) if lines else {}
            except ValueError:
                _fail("incomplete temporary restore custody handoff; retaining output")
            if not isinstance(entries, dict):
                _fail("invalid temporary restore custody handoff; retaining output")
            if len(lines) == 2:
                if not re.fullmatch(r"[0-9]+:[0-9]+", lines[1]):
                    _fail("invalid generated report custody; retaining output")
                entries["zeroos-restore.data/RESTORE-QUALIFICATION.json"] = lines[1]
            if args.command == "assert-qualified-restore":
                if len(lines) != 2 or "zeroos-restore.data/RESTORE-INFO.txt" not in entries or _object_id(item) != args.identity:
                    _fail("qualified temporary restore handoff is incomplete or replaced")
                # The report writer and the copy owner issued these identities independently.
                current = {name: f"{entry.device}:{entry.inode}" for name, entry in _scan(parent).identities.items()}
                if current != entries or _object_id(os.lstat(parent)) != args.identity:
                    _fail("qualified temporary restore no longer matches the reserved output")
            else:
                _clear_restore(parent, args.identity, entries)
        elif args.command == "cleanup-output":
            cleanup_output(_receipt(args))
            print("output_cleanup=removed")
        elif args.command == "create":
            inventory = create_manifest(args.backup)
            print(f"inventory_files={len(inventory.payload_files)}")
        elif args.command == "verify":
            inventory, validated = verify_backup(args.backup, validate_json=True)
            print(f"inventory_files={len(inventory.payload_files)}")
            print(f"validated_json={validated}")
        else:
            owned: Dict[str, str] = {}
            validated, include_runtime = restore_backup(args.backup, args.destination, owned=owned)
            if args.custody_fd is not None:
                restore_fd = _root_fd(args.destination)
                try:
                    if _object_id(os.fstat(restore_fd)) != owned[""]:
                        _fail("temporary restore changed before qualification")
                    info_fd = os.open("RESTORE-INFO.txt", os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                                      0o600, dir_fd=restore_fd)
                    with os.fdopen(info_fd, "w") as info:
                        owned["RESTORE-INFO.txt"] = _object_id(os.fstat(info.fileno()))
                        stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
                        info.write(f"zeroOS temporary restore\nrestoredAt={stamp}\nsourceBackup={args.backup}\n"
                                   f"includedRuntime={int(include_runtime)}\nliveRootsChanged=no\n")
                finally:
                    os.close(restore_fd)
                entries = {("zeroos-restore.data/" + key if key else "zeroos-restore.data"): value for key, value in owned.items()}
                with os.fdopen(os.dup(args.custody_fd), "w") as handoff:
                    json.dump(entries, handoff, separators=(",", ":"))
            print(f"restored_json={validated}")
            print(f"included_runtime={1 if include_runtime else 0}")
    except (InventoryError, OSError) as error:
        print(f"backup_inventory.py: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
