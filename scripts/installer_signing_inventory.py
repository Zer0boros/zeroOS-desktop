"""Encode stage evidence from a measured tree and independently verified signer observations.

This encoder does not inspect a live signature or grant a release approval.
"""
import re
from hashlib import sha256
from pathlib import PurePosixPath

from installer_runtime_contents import path_parts
from rollback_kit import encoded, inventory_digest


def _check(condition):
    if not condition:
        raise ValueError('Signing inventory evidence differs from the measured release.')


def _matches(pattern, value):
    return type(value) is str and re.fullmatch(pattern, value) is not None


def _sha(value):
    return _matches('[a-f0-9]{64}', value)


def payload_pin(rows, path):
    """Use the ordinary inventory encoding with its root rebased to a dot."""
    prefix = '' if path == '.' else path + '/'
    subtree = []
    for row in rows:
        name = row['path']
        if name == path:
            subtree.append(dict(row, path='.'))
        elif name.startswith(prefix):
            subtree.append(dict(row, path=name[len(prefix):]))
    return inventory_digest(sorted(subtree, key=lambda row: row['path']))


def _entries(rows):
    _check(type(rows) is list and rows)
    by_name = {}
    basic = {'path', 'type', 'mode', 'bytes'}
    for row in rows:
        _check(type(row) is dict and basic <= row.keys())
        path, kind = row['path'], row['type']
        if path != '.':
            path_parts(path)
        _check(path not in by_name and type(row['mode']) is int and 0 <= row['mode'] <= 0o7777)
        _check(type(row['bytes']) is int and row['bytes'] >= 0)
        if kind == 'directory':
            _check(set(row) == basic and row['bytes'] == 0)
        elif kind == 'file':
            _check(set(row) == basic | {'sha256'} and _sha(row['sha256']))
        else:
            _check(kind == 'symlink' and set(row) == basic | {'target', 'sha256'})
            path_parts(row['target'], target=True)
            data = row['target'].encode()
            _check(len(data) == row['bytes'] and sha256(data).hexdigest() == row['sha256'])
        by_name[path] = row
    _check(by_name.get('.', {}).get('type') == 'directory')
    for name in by_name:
        parent = str(PurePosixPath(name).parent)
        _check(by_name.get(parent, {}).get('type') == 'directory')
    return by_name


def _signature(proof, digest, codeless):
    _check(type(proof) is dict and set(proof) == {'digest', 'cdhash', 'identifier', 'team',
           'signatureKind', 'drSHA256', 'flags', 'entitlementsSHA256', 'timestamp'})
    _check(proof['digest'] == digest and _sha(proof['drSHA256']))
    _check(_matches(r'[A-Za-z0-9][A-Za-z0-9.\-]{0,254}', proof['identifier']))
    _check(proof['signatureKind'] in ('developer-id', 'apple', 'vendor', 'self'))
    _check(proof['team'] is None or _matches('[A-Z0-9]{10}', proof['team']))
    if proof['signatureKind'] == 'developer-id':
        _check(proof['team'] is not None)
    _check(proof['timestamp'] in ('verified', 'absent'))
    _check(_matches('[0-9a-f]{40}', proof['cdhash']) or (codeless and proof['cdhash'] is None))
    if codeless:
        _check(proof['flags'] is None and proof['entitlementsSHA256'] is None)
    else:
        _check(type(proof['flags']) is int and 0 <= proof['flags'] <= 0xffffffff)
        _check(_sha(proof['entitlementsSHA256']))


def inventory_evidence(rows, policy, observations):
    """Every path must have an independently classified role and one evidence row."""
    entries = _entries(rows)
    _check(type(policy) is dict and type(observations) is dict and
           set(entries) == set(policy) == set(observations))
    artifacts = []
    for path, row in sorted(entries.items()):
        role, kind = policy[path]
        _check(_matches('[a-z][a-z0-9-]{0,63}', role))
        proof = observations[path]
        if kind == 'data':
            _check(type(proof) is dict and set(proof) == {'sealSHA256'} and _sha(proof['sealSHA256']))
        else:
            _check(kind in ('code', 'codeless') and row['type'] in ('file', 'directory'))
            _check(kind != 'codeless' or row['type'] == 'directory')
            digest = payload_pin(rows, path) if row['type'] == 'directory' else row['sha256']
            _signature(proof, digest, kind == 'codeless')
        artifacts.append(dict(entry=row, role=role, kind=kind, proof=proof))
    return encoded(dict(version=1, artifacts=artifacts))
