"""Inspect a bounded ZIP branch of S9's independently authenticated payload inventory.

Rows use a tuple for nested member names. Classification and expected digests must
come from the production build inputs, never from enumerating the image being tested.
This is not a scanner for DMGs, arbitrary ZIP metadata, native binaries or wheels.
"""
from hashlib import sha256
from io import BytesIO
import re
import stat
from struct import error as StructError, pack, unpack_from
from time import monotonic
from zlib import error as ZlibError
from zipfile import BadZipFile, ZIP_STORED, ZIP_DEFLATED, ZipFile, ZipInfo

from installer_release_terms import ReleaseTerms, required_byte
from installer_image_privacy import FoldedIdentityTerms, MountedContentScanner, PrivacyHold, document_reader, _first_match, check_private_key_markers


_HOLD = 'Release privacy check incomplete or blocked.'
_HEX = re.compile('[0-9a-f]{64}')
_LIMIT = 256 * 1024 * 1024
_MAX_SCAN_BYTES = 3 * _LIMIT
_MAX_FINGERPRINTS = 256
_MAX_SECONDS = 120.0
_CHUNK = 1024 * 1024


def _require(ok):
    if not ok:
        raise ValueError(_HOLD)


def _inspect_member_document(name, content, budget, observe, *, binary, patterns):
    reader = document_reader('archive-document')
    reader.inspect_stream(name, BytesIO(content), len(content), budget, observe, binary=binary,
                   shortest_term=reader.shortest_encoded_term(patterns))


def verify_term_pins(fingerprints, patterns, *, allow_empty_terms=False):
    _require(type(fingerprints) in (set, frozenset, list, tuple)
             and int(not allow_empty_terms) <= len(fingerprints) <= _MAX_FINGERPRINTS)
    expected = set()
    for entry in fingerprints:
        _require(type(entry) in (tuple, list) and len(entry) == 2)
        width, digest = entry
        _require(type(width) is int and 1 <= width <= 1024
                 and type(digest) is str and _HEX.fullmatch(digest))
        expected.add((width, digest))
    _require(type(patterns) is tuple and len(patterns) == len(expected) == len(fingerprints)
             and all(type(term) is bytes and 1 <= len(term) <= 1024 for term in patterns))
    _require({(len(term), sha256(term).hexdigest()) for term in patterns} == expected)


class _ExactMatcher:
    """Aho–Corasick over transient terms bound to the independent SHA-256 set."""

    def __init__(self, fingerprints, patterns, *, allow_empty_terms=False):
        verify_term_pins(fingerprints, patterns, allow_empty_terms=allow_empty_terms)
        self._matcher = ReleaseTerms(patterns)
        self._literal_guard = required_byte(patterns)
        self._patterns = patterns
        self._width = max(map(len, patterns), default=0)

    def screen(self, raw, deadline):
        if not self._patterns:
            return
        # Only skip the exact matcher on the complete byte string. A chunk
        # without the marker could still start a match in the following chunk.
        if self._literal_guard is not None and self._literal_guard not in raw:
            _require(monotonic() < deadline)
            return
        state = 0
        for offset in range(0, len(raw), _CHUNK):
            _require(monotonic() < deadline)
            state = self._matcher.advance(memoryview(raw)[offset:offset + _CHUNK], state)
            if state < 0:
                start = max(0, offset - self._width)
                index = _first_match(raw[start:offset + _CHUNK], self._patterns)
                raise PrivacyHold('identity-exact', start + index, 'archive-member')


def _local_zip64_sizes(data, entry, content_size):
    """Rebuild the optional local size pair. The central extra must already be empty."""
    name_length, extra_length = unpack_from('<HH', data, entry.header_offset + 26)
    if extra_length == 0:
        return b''
    expected = pack('<HHQQ', 1, 16, content_size, entry.compress_size)
    offset = entry.header_offset + 30 + name_length
    _require(extra_length == len(expected) and data[offset:offset+extra_length] == expected)
    return expected


def check_zip_branch(raw, expected_digest, inventory, fingerprints, *, patterns=(), budget=None, information=None, allow_empty_terms=False):
    """Return inspected member count. Patterns must be transient and preauthorized."""
    try:
        deadline = monotonic() + _MAX_SECONDS
        _require(type(raw) is bytes and len(raw) <= _LIMIT)
        if sha256(raw).hexdigest() != expected_digest:
            raise PrivacyHold('archive-digest', 0, 'archive-approval')
        _require(type(inventory) is dict and 0 < len(inventory) <= 512)
        matcher = _ExactMatcher(fingerprints, patterns, allow_empty_terms=allow_empty_terms)
        folded = FoldedIdentityTerms(patterns)
        raw_scanner = MountedContentScanner(patterns, budget=budget, information=information)
        seen = set()
        remaining = _LIMIT
        scan_bytes = _MAX_SCAN_BYTES

        def screen(data):
            nonlocal scan_bytes
            if budget is not None:
                budget.charge(len(data))
            scan_bytes -= len(data)
            _require(scan_bytes >= 0)
            matcher.screen(data, deadline)

        def walk(data, path):
            nonlocal remaining
            _require(len(path) < 8 and monotonic() < deadline)
            screen(data)
            # Reconstruct only from fields this bounded release profile understands.
            # Comparing the complete representation also covers bytes outside member bodies.
            rebuilt = BytesIO()
            try:
                opened = ZipFile(BytesIO(data))
            except (BadZipFile, StructError, EOFError):
                raise PrivacyHold('archive-open', None, 'archive-parser') from None
            with opened as archive, ZipFile(rebuilt, 'w') as verified:
                _require(not archive.comment and 0 < len(archive.infolist()) <= 512)
                for entry in archive.infolist():
                    name = entry.orig_filename
                    _require(name == entry.filename and '\\' not in name
                             and all(part not in ('', '.', '..') for part in name.split('/')))
                    key = path + (name,)
                    _require(key not in seen and key in inventory)
                    _require(not entry.extra and not entry.comment and not entry.flag_bits & 1
                             and entry.compress_type in (ZIP_STORED, ZIP_DEFLATED)
                             and stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG))
                    remaining -= entry.file_size
                    _require(remaining >= 0)
                    kind, digest = inventory[key]
                    encoded = name.encode('utf-8')
                    screen(encoded)
                    folded.check(name)
                    if budget is not None:
                        budget.charge(entry.file_size)
                    content = archive.read(entry)
                    _require(sha256(content).hexdigest() == digest)
                    check_private_key_markers(name, BytesIO(content), digest, information=information)
                    info = ZipInfo(name, entry.date_time)
                    info.create_system = 3
                    info.external_attr = (stat.S_IFMT(entry.external_attr >> 16) | 0o600) << 16
                    info.extra = _local_zip64_sizes(data, entry, len(content))
                    verified.writestr(info, content, compress_type=entry.compress_type)
                    # zipfile serializes this same ZipInfo again for the central directory.
                    info.extra = b''
                    seen.add(key)
                    if kind == 'zip':
                        walk(content, key)
                    else:
                        _require(kind in ('text', 'binary', 'upstream-notice'))
                        if kind in ('text', 'upstream-notice'):
                            text = content.decode('utf-8')
                            _require(all(c.isprintable() or c in '\n\r\t' for c in text))
                        check_field = raw_scanner.documentary_fields()
                        def decoded(data):
                            nonlocal scan_bytes
                            scan_bytes -= len(data)
                            _require(scan_bytes >= 0 and monotonic() < deadline)
                            check_field(data)
                        _inspect_member_document(name, content, budget, decoded, binary=kind == 'binary',
                                                 patterns=patterns)
                        screen(content)
                        observe = raw_scanner.stream(layer='archive-member')
                        for offset in range(0, len(content), _CHUNK):
                            observe(content[offset:offset + _CHUNK])
                        observe.finish()

            _require(rebuilt.getvalue() == data)

        walk(raw, ())
        _require(monotonic() < deadline and seen == set(inventory))
        return len(seen)
    except PrivacyHold:
        raise
    except (ValueError, KeyError, TypeError, BadZipFile, OSError, RuntimeError, EOFError, StructError, ZlibError, OverflowError):
        pass
    raise ValueError(_HOLD)
