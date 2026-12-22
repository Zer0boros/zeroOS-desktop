"""Admit third-party payload members against an independently pinned qualified inventory."""
from collections.abc import Mapping
from dataclasses import dataclass
from hashlib import sha256
import json
from pathlib import PurePosixPath
import re
from types import MappingProxyType

from installer_runtime_members import release_tool_member
from rollback_kit import inventory_digest


MAX_INVENTORY_BYTES = 16 * 1024 * 1024
DEPENDENCY_ROOTS = ('node_modules', 'runtime')
_PIN = re.compile(r'[a-f0-9]{64}\Z')
_ERROR = 'The qualified dependency inventory differs.'


def _require(condition):
    if not condition:
        raise ValueError(_ERROR)


def dependency_path(name):
    return isinstance(name, str) and name.partition('/')[0] in DEPENDENCY_ROOTS


def _pin(value):
    return isinstance(value, str) and _PIN.fullmatch(value) is not None


def _unique(pairs):
    result = dict(pairs)
    _require(len(result) == len(pairs))
    return result


def _inventory_row(row):
    _require(type(row) is dict)
    kind = row.get('type')
    names = {'path', 'type', 'mode', 'bytes'}
    _require(kind in ('directory', 'file', 'symlink') and type(row.get('mode')) is int
             and 0 <= row['mode'] <= 0o7777 and type(row.get('bytes')) is int and row['bytes'] >= 0)
    if kind == 'directory':
        _require(row['bytes'] == 0)
    else:
        names.add('sha256')
        _require(_pin(row.get('sha256')))
    if kind == 'symlink':
        names.add('target')
        target = row.get('target')
        _require(isinstance(target, str) and target and '\0' not in target and not target.startswith('/'))
        encoded = target.encode('utf-8')
        _require(len(encoded) == row['bytes'] and sha256(encoded).hexdigest() == row['sha256'])
    name = row.get('path')
    _require(set(row) == names and isinstance(name, str) and '\0' not in name
             and (name == '.' or not any(p in ('', '.', '..') for p in name.split('/'))))
    return name


@dataclass(frozen=True, init=False)
class QualifiedDependencyEvidence:
    inventory_sha256: str
    _rows: Mapping

    def __init__(self, raw, approved_sha256):
        _require(type(raw) is bytes and 0 < len(raw) <= MAX_INVENTORY_BYTES and _pin(approved_sha256)
                 and sha256(raw).hexdigest() == approved_sha256)
        try:
            record = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
            # 205 X22 (Owner L226): no content scan runs in the build, so the record carries no scan receipt.
            _require(type(record) is dict and set(record) == {'schema', 'files', 'digest'}
                     and type(record['schema']) is int and record['schema'] == 1 and type(record['files']) is list
                     and _pin(record['digest']) and inventory_digest(record['files']) == record['digest'])
            selected = {}
            directories = set()
            names = set()
            for row in record['files']:
                name = _inventory_row(row)
                _require(name not in names)
                names.add(name)
                if row['type'] == 'directory':
                    directories.add(name)
                if dependency_path(name):
                    _require(not release_tool_member(name))
                    selected[name] = MappingProxyType(row)
            _require('.' in directories and all(str(PurePosixPath(n).parent) in directories for n in names))
        except (UnicodeError, RecursionError, TypeError, KeyError) as error:
            raise ValueError(_ERROR) from error
        object.__setattr__(self, 'inventory_sha256', approved_sha256)
        object.__setattr__(self, '_rows', MappingProxyType(selected))

    def row(self, source_relative):
        _require(isinstance(source_relative, str) and source_relative in self._rows)
        return self._rows[source_relative]

    def check_row(self, source_relative, observed_row):
        """The caller maps a fixed installed path to its verified upstream release path."""
        expected = self.row(source_relative)
        _require(isinstance(observed_row, Mapping) and set(observed_row) == set(expected)
                 and isinstance(observed_row['path'], str)
                 and all(type(observed_row[key]) is type(value) and observed_row[key] == value
                         for key, value in expected.items() if key != 'path'))

    def check_release_rows(self, rows):
        """Compare all release-relative third-party rows, including missing and duplicate members."""
        seen = set()
        if isinstance(rows, Mapping):
            _require(all(isinstance(row, Mapping) and name == row.get('path') for name, row in rows.items()))
            rows = rows.values()
        for row in rows:
            _require(isinstance(row, Mapping) and isinstance(row.get('path'), str))
            name = row['path']
            if dependency_path(name):
                _require(name not in seen)
                self.check_row(name, row)
                seen.add(name)
        _require(seen == self._rows.keys())


def admit_dependency_evidence(qualified_raw, independently_pinned_sha):
    """The authenticated release profile or independent build approval supplies the SHA."""
    return QualifiedDependencyEvidence(qualified_raw, independently_pinned_sha)
