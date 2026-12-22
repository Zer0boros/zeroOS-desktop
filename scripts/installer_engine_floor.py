"""Read canonical S8 evidence. Authentication alone does not establish settlement.

Callers must supply the independently verified official team, enrollment and
held cutover root. Before using a record they must prove the selected attempt's
publication and compare its bindings. These readers do not create or adopt state.
"""
import hmac
import json
import re

from installer_enrolled_cutover import derived_key
from installer_issuer_runtime import ISSUER_ID
from installer_maintenance_engine import TX, canonical


class FloorEvidenceError(ValueError):
    pass


_SHA = re.compile(r'[a-f0-9]{64}')
_TEAM = re.compile(r'[A-Z0-9]{10}')
_MAX_BYTES = 8192


def _require(condition):
    if not condition:
        raise FloorEvidenceError('The installer engine evidence could not be verified.')


def _matches(pattern, value):
    return type(value) is str and pattern.fullmatch(value) is not None


def _fields(row, keys):
    _require(type(row) is dict and row.keys() == keys)


def _issuer(row, expected_team):
    _fields(row, {'team', 'identifier', 'role', 'executableSHA256', 'engine'})
    _require(_matches(_TEAM, expected_team) and row['team'] == expected_team)
    _require(row['role'] == 'issuer' and row['identifier'] == ISSUER_ID)
    _require(_matches(_SHA, row['executableSHA256']))
    _require(type(row['engine']) is int and 2 <= row['engine'] <= 999_999_999)


def _read(raw, key, volume, root, enrollment, purpose):
    _require(type(raw) is bytes and 0 < len(raw) <= _MAX_BYTES)
    _require(type(key) is bytes and len(key) == 32 and _matches(_SHA, enrollment))
    try:
        envelope = json.loads(raw)
        # Exact byte equality also rules out duplicate members, whitespace and
        # alternate number/character encodings before they can be authenticated.
        _require(canonical(envelope) == raw)
    except (UnicodeError, RecursionError, ValueError) as error:
        raise FloorEvidenceError('The installer engine record is malformed.') from error
    _fields(envelope, {'body', 'mac'})
    body = envelope['body']
    _require(type(body) is dict and _matches(_SHA, envelope['mac']))
    _require(type(body.get('format')) is int and body['format'] == 1)
    _require(body.get('enrollment') == enrollment)
    custody = body.get('root')
    _require(type(custody) is list and len(custody) == 2
             and type(custody[0]) is int and 0 < custody[0] < 2**128
             and type(custody[1]) is int and 0 < custody[1] < 2**64)
    _require(volume.identity_at(root) == custody)
    signing_key = derived_key(key, volume, root, enrollment, purpose)
    tag = hmac.digest(signing_key, canonical(body), 'sha256').hex()
    _require(hmac.compare_digest(envelope['mac'], tag) and volume.identity_at(root) == custody)
    return body


def read_witness(raw, key, volume, root, enrollment, *, expected_team):
    body = _read(raw, key, volume, root, enrollment, 'engine-witness-v1')
    _fields(body, {'format', 'kind', 'transaction', 'enrollment', 'root', 'target',
                   'settlement', 'issuer', 'priorFloor'})
    _issuer(body['issuer'], expected_team)
    _require(_matches(TX, body['transaction']) and _matches(_SHA, body['target']))
    binding = body['settlement']
    if body['kind'] == 'fresh':
        _fields(binding, {'nonce', 'receiptSHA256'})
        _require(binding['nonce'] == body['transaction'] and _matches(_SHA, binding['receiptSHA256']))
        _require(body['priorFloor'] is None)
    else:
        _require(body['kind'] == 'update')
        _fields(binding, {'journalBinding'})
        _require(_matches(_SHA, binding['journalBinding']))
        # Only the later coordinator may admit an absent floor on the 69203 bridge.
        _require(body['priorFloor'] is None or _matches(_SHA, body['priorFloor']))
    return body


def read_floor(raw, key, volume, root, enrollment, *, expected_team):
    body = _read(raw, key, volume, root, enrollment, 'engine-floor-v1')
    _fields(body, {'format', 'enrollment', 'root', 'settledBy', 'writer', 'floor'})
    _issuer(body['writer'], expected_team)
    _require(_matches(_SHA, body['settledBy']))
    # Every writer must independently meet both the initial witness and the
    # existing floor. A durable forward write records that actual issuer.
    _require(type(body['floor']) is int and 2 <= body['floor'] <= body['writer']['engine'])
    return body
