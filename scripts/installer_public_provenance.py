"""Reconcile L97's observed payload with an independently approved provenance lock."""
from hashlib import sha256
import re

from installer_runtime_contents import decode_canonical, path_parts


_ERROR = 'Public image provenance could not be verified.'
_MAX_BYTES = 64 * 1024 * 1024
_MAX_MEMBERS = 250000
_KINDS = frozenset({
    'product-source',
    'generated-release-data',
    'signed-code',
    'apple-signing-metadata',
    'locked-dependency',
    'third-party-notice',
})


def _require(condition):
    if not condition:
        raise ValueError(_ERROR)


def _pin(value):
    return type(value) is str and re.fullmatch('[a-f0-9]{64}', value) is not None


def verify_provenance(raw, approved_sha256, image_sha256, observed):
    """Check exact path and content coverage against approval held outside the image.

    The caller authenticates the lock, its evidence references and the final image
    measurement. Each observed key uses the release scanner's expanded path namespace.
    """
    _require(type(raw) is bytes and 0 < len(raw) <= _MAX_BYTES)
    _require(_pin(approved_sha256) and sha256(raw).hexdigest() == approved_sha256)
    _require(_pin(image_sha256) and type(observed) is dict and 0 < len(observed) <= _MAX_MEMBERS)
    try:
        lock = decode_canonical(raw, _MAX_BYTES)
        _require(type(lock) is dict and set(lock) == {'version', 'imageSHA256', 'members'})
        _require(type(lock['version']) is int and lock['version'] == 1 and lock['imageSHA256'] == image_sha256)
        members = lock['members']
        _require(type(members) is list and len(members) == len(observed))
        counted = set()
        for row in members:
            _require(type(row) is dict and set(row) == {'path', 'sha256', 'kind', 'evidenceSHA256'})
            name = row['path']
            path_parts(name)
            _require(name not in counted and _pin(row['sha256']) and observed.get(name) == row['sha256'])
            _require(type(row['kind']) is str and row['kind'] in _KINDS and _pin(row['evidenceSHA256']))
            counted.add(name)
    except ValueError:
        raise ValueError(_ERROR) from None
    return approved_sha256


def read_approved_lists(raw, approved_sha256, image_sha256, inputs, *, inspection=False, allow_empty_terms=False,
                        build=False):
    """Derive exact expected rows solely from release-authorized build evidence.

    build=True is the release build's role policy (205 X22): version 3, no scan limits and no name pins.
    """
    try:
        _require(type(raw) is bytes and 0 < len(raw) <= _MAX_BYTES and _pin(approved_sha256)
                 and sha256(raw).hexdigest() == approved_sha256 and _pin(image_sha256))
        approval = decode_canonical(raw, _MAX_BYTES)
        _require(type(approval) is dict and type(approval.get('version')) is int
                 and (approval['version'] == 3 if build else
                      approval['version'] in (1, 2) and (not inspection or approval['version'] == 2)))
        fields = {'version', 'imageSHA256', 'rootMetadataSHA256', 'inputSHA256s', 'identityPins'}
        if approval['version'] == 2:
            fields.add('scanLimits')
        _require(set(approval) == fields and approval['imageSHA256'] == image_sha256 and _pin(approval['rootMetadataSHA256']))
        fingerprints = approval['identityPins']
        _require(type(fingerprints) is list and (fingerprints == [] if build else
                                                 int(not allow_empty_terms) <= len(fingerprints) <= 128))
        for entry in fingerprints:
            _require(type(entry) is list and len(entry) == 2 and type(entry[0]) is int
                     and 1 <= entry[0] <= 1024 and _pin(entry[1]))
        approved_terms = frozenset(tuple(entry) for entry in fingerprints)
        _require(len(approved_terms) == len(fingerprints))
        refs = approval['inputSHA256s']
        _require(type(inputs) is dict and type(refs) is list and 0 < len(refs) <= _MAX_MEMBERS
                 and all(_pin(pin) for pin in refs) and len(set(refs)) == len(refs) and set(refs) == inputs.keys())
        remaining = _MAX_BYTES - len(raw)
        counted = 0
        mounted, metadata, archives, nested = {}, {'.': approval['rootMetadataSHA256']}, {}, []
        binary_members = set()
        for reference in refs:
            data = inputs[reference]
            _require(type(data) is bytes and 0 < len(data) <= remaining and sha256(data).hexdigest() == reference)
            remaining -= len(data)
            evidence = decode_canonical(data, _MAX_BYTES)
            _require(type(evidence) is dict and set(evidence) == {'version', 'kind', 'mounted', 'nested'}
                     and type(evidence['version']) is int and evidence['version'] == 1
                     and type(evidence['kind']) is str and evidence['kind'] in _KINDS
                     and type(evidence['mounted']) is list and type(evidence['nested']) is list
                     and (evidence['mounted'] or evidence['nested']))
            counted += len(evidence['mounted']) + len(evidence['nested'])
            _require(counted <= _MAX_MEMBERS)
            for item in evidence['mounted']:
                _require(type(item) is dict and set(item) == {'path', 'type', 'mode', 'sha256', 'metadataSHA256'})
                name, kind, mode = item['path'], item['type'], item['mode']
                path_parts(name)
                _require(name not in mounted and type(kind) is str and kind in ('directory', 'file', 'text', 'binary', 'link', 'zip')
                         and (not inspection or kind != 'file')
                         and type(mode) is int and 0 <= mode <= 0o7777 and _pin(item['metadataSHA256'])
                         and (item['sha256'] is None if kind == 'directory' else _pin(item['sha256'])))
                if kind == 'binary':
                    binary_members.add(name)
                mounted[name] = ('file' if kind in ('text', 'binary', 'zip') else kind, mode, item['sha256'])
                metadata[name] = item['metadataSHA256']
                if kind == 'zip':
                    archives[name] = {}
            nested.extend((evidence['kind'], item) for item in evidence['nested'])
        _require(bool(mounted))
        for name in mounted:
            parent = name.rpartition('/')[0]
            _require(not parent or parent in mounted and mounted[parent][0] == 'directory')
        for category, item in nested:
            _require(type(item) is dict and set(item) == {'archive', 'path', 'type', 'sha256'})
            owner, parts, kind = item['archive'], item['path'], item['type']
            _require(type(owner) is str and owner in archives and type(parts) is list and 1 <= len(parts) <= 8
                     and type(kind) is str and kind in ('zip', 'text', 'binary', 'upstream-notice') and _pin(item['sha256'])
                     and (kind != 'upstream-notice' or category == 'third-party-notice'))
            for part in parts:
                path_parts(part)
            key = tuple(parts)
            _require(key not in archives[owner] and len(archives[owner]) < 512)
            archives[owner][key] = kind, item['sha256']
        for branch in archives.values():
            _require(bool(branch))
            parents = {key[:-1] for key in branch if len(key) > 1}
            _require(parents == {key for key, (kind, _) in branch.items() if kind == 'zip'})
        result = mounted, metadata, archives, approved_terms
        return (*result, approval.get('scanLimits'), binary_members) if inspection else result
    except (ValueError, KeyError, TypeError, RecursionError):
        pass
    raise ValueError(_ERROR)
