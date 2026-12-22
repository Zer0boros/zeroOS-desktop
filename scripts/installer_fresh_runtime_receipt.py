"""Read a mapped Fresh publication receipt against independently verified custody facts."""
from hashlib import sha256
import re

from installer_runtime_contents import decode_canonical, verify_fresh_placement
from installer_transaction import STEPS, _validated_record
from rollback_kit import encoded


_LIMIT = 8192
_STEPS = STEPS[2:]
_CORE_FIELDS = {'version', 'binding', 'steps', 'state', 'intent', 'undone', 'failure', 'identities'}
_FIELDS = _CORE_FIELDS | {'placement', 'placementSHA256'}
_SHA = re.compile('[a-f0-9]{64}')
_ERROR = 'The mapped Fresh installation receipt could not be verified.'


def _check(condition):
    if not condition:
        raise ValueError(_ERROR)


def _pin(value):
    return type(value) is str and _SHA.fullmatch(value) is not None


def committed_archive_record(raw):
    """Structural observation for hashing an already authenticated archive, never recovery."""
    _check(type(raw) is bytes and 0 < len(raw) <= _LIMIT)
    body = decode_canonical(raw, _LIMIT)
    _check(type(body) is dict and set(body) == _FIELDS and body['state'] == 'committed')
    placement = body['placement']
    _check(type(placement) is dict and set(placement) == {'version', 'attempt', 'uid', 'target', 'prior'})
    identities = body['identities']
    _check(type(identities) is list and len(identities) == len(_STEPS))
    return verify_receipt(raw, receipt_sha256=sha256(raw).hexdigest(), placement_sha256=body['placementSHA256'],
                          binding=body['binding'], attempt=placement['attempt'], uid=placement['uid'],
                          target=placement['target'], slots=dict(zip(_STEPS, identities)))


def verify_receipt(raw, *, receipt_sha256, placement_sha256, binding, attempt, uid, target, slots):
    """The owner supplies a pinned receipt, the attempt binding, and held-slot observations.

    Pending callers obtain the pin during the verified receipt custody read and
    check consistency against the fence. Archived callers use enrolled evidence.
    The binding must include the verified volume UUID and durable file IDs of
    the selected configuration file and workspace root, with the configuration
    and Identity-store digest checks retained. Its owner still computes and
    validates that binding before calling this reader.
    An accepted record supplies no placement or rollback authority by itself.
    """
    _check(type(raw) is bytes and 0 < len(raw) <= _LIMIT and _pin(receipt_sha256)
           and sha256(raw).hexdigest() == receipt_sha256)
    try:
        body = decode_canonical(raw, _LIMIT)
        _check(type(body) is dict and set(body) == _FIELDS and type(body['version']) is int
               and body['version'] == 3 and body['steps'] == list(_STEPS))
        _check(_pin(binding) and body['binding'] == binding and body['placementSHA256'] == placement_sha256)
        verify_fresh_placement(encoded(body['placement']), digest=placement_sha256,
                               attempt=attempt, uid=uid, target=target)
        _check(type(slots) is dict and set(slots) == set(_STEPS))
        measured = [slots[step] for step in _STEPS]
        for pair in measured:
            _check(type(pair) is list and len(pair) == 2 and type(pair[0]) is int
                   and pair[0] == target['volumeUUID'] and type(pair[1]) is int and 0 < pair[1] < 2**64)
        _check(encoded(body['identities']) == encoded(measured))
        # Reuse only the established publication state and counter rules.
        # The returned receipt retains its version and volume-bound identities.
        core = {field: body[field] for field in _CORE_FIELDS}
        core['version'] = 2
        _validated_record(None, lambda _: core, read_raw=lambda _: raw)
        return body
    except (ValueError, TypeError, RecursionError):
        raise ValueError(_ERROR) from None
