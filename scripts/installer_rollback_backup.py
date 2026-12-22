"""Read-only pre-update guard for a recorded 69194 rollback backup."""
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat

import backup_inventory as inventory
from installer_maintenance_engine import read_file
from qualification import real
from restore_promotion import PromotionError, identity_evidence


ROLLBACK_BACKUP_69194 = ('Create and verify a regular data backup in zeroOS 69194 within 24 hours before updating. '
                         'Build 69194 can reject backups created with Part 2K or later.')
_LEGACY_EXCLUSIONS = ('runtime/ (unless --include-runtime), .zeroos/last-session.json, models/, node_modules/, '
                      'source checkout, model/cache extensions (*.safetensors, *.mlx, *.gguf, *.bin, *.pt, '
                      '*.pth, *.onnx, *.ckpt, *.model)')
_LEGACY_SUFFIXES = ('.safetensors', '.gguf', '.mlx', '.bin', '.pt', '.pth', '.onnx', '.ckpt', '.model')
_LEGACY_FIELDS = frozenset(('backupSchemaVersion', 'scope', 'createdAt', 'dataRoot', 'captureMode',
                           'includedRuntime', 'runtimeExcludedByDefault', 'modelsExcluded',
                           'sourceCheckoutExcluded', 'lifecycleMarkerExcluded', 'excludedPaths'))
_MAX_AGE = timedelta(hours=24)
_ISO_UTC = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{3})?Z')
_BACKUP_NAME = re.compile(r'zeroOS-data-backup-[0-9]{8}-[0-9]{6}')
_STATUS_LIMIT = 16 * 1024 * 1024


class RollbackBackupRefusal(ValueError):
    """Values-free prerequisite failure."""


@dataclass(frozen=True, repr=False)
class RollbackBackupProof:
    status_sha: str
    metadata_sha: str
    manifest: tuple
    source_objects: tuple
    archive_identity: inventory.Identity
    entries: tuple


def _refuse():
    raise RollbackBackupRefusal(ROLLBACK_BACKUP_69194)


def _pairs(rows):
    result = dict(rows)
    if len(result) != len(rows):
        _refuse()
    return result


def _timestamp(value):
    if not isinstance(value, str) or not _ISO_UTC.fullmatch(value):
        _refuse()
    return datetime.fromisoformat(value[:-1] + '+00:00')


def _directory(value):
    if (not isinstance(value, str) or not value.startswith('/') or value == '/'
            or len(value.encode('utf-8')) > 1024 or any(ord(char) < 32 or ord(char) == 127 for char in value)):
        _refuse()
    path = Path(value)
    if str(path) != value or path.resolve(strict=True) != path:
        _refuse()
    return real(path, os.getuid(), 'directory')


def _source_objects(*paths):
    facts = (path.lstat() for path in paths)
    return tuple((info.st_dev, info.st_ino) for info in facts)


def _record(raw, observed):
    status = json.loads(raw, object_pairs_hook=_pairs)
    if not isinstance(status, dict) or status.get('state') != 'succeeded' or status.get('verification') != 'passed':
        _refuse()
    name = status.get('backupName')
    if not isinstance(name, str) or not _BACKUP_NAME.fullmatch(name):
        _refuse()
    entries = status.get('verificationReceipts')
    receipt = entries.get(name) if isinstance(entries, dict) else None
    if (not isinstance(receipt, dict) or type(receipt.get('schemaVersion')) is not int
            or receipt['schemaVersion'] != 1 or receipt.get('name') != name or receipt.get('result') != 'passed'
            or receipt.get('capturedAt') != status.get('capturedAt')
            or not isinstance(receipt.get('artifactFingerprint'), str)
            or not re.fullmatch(r'[a-f0-9]{64}', receipt['artifactFingerprint'])):
        _refuse()
    captured = _timestamp(status['capturedAt'])
    started = _timestamp(status.get('startedAt'))
    attempted = _timestamp(receipt.get('attemptedAt'))
    verified = _timestamp(receipt.get('verifiedAt'))
    original_verified = _timestamp(status.get('verifiedAt'))
    finished = _timestamp(status.get('finishedAt'))
    if not (observed - _MAX_AGE <= captured and started <= captured <= original_verified <= finished <= observed
            and captured <= attempted <= verified <= observed and original_verified <= verified):
        _refuse()
    return status, name, captured, receipt['artifactFingerprint']


def _legacy_number(value):
    """Convert Linux/macOS stat numbers through the old Node double/string boundary."""
    value = float(value)
    if value == 0:
        return '0'
    shortest = repr(value)
    if 1e-6 <= abs(value) < 1e21:
        rendered = format(Decimal(shortest), 'f')
        return rendered.rstrip('0').rstrip('.') if '.' in rendered else rendered
    significand, exponent = shortest.split('e')
    return f"{significand.removesuffix('.0')}e{int(exponent):+d}"


def _legacy_milliseconds(nanoseconds):
    # Node's fs.Stats uses two double operations, rather than rounding
    # nanoseconds to a single double and scaling that representation.
    seconds, remainder = divmod(nanoseconds, 1_000_000_000)
    return float(seconds) * 1000 + float(remainder) / 1_000_000


def _legacy_stat(identity):
    kind = 'directory' if stat.S_ISDIR(identity.mode) else 'file'
    fields = (identity.device, identity.inode, identity.mode, identity.links, identity.size,
              _legacy_milliseconds(identity.modified_ns), _legacy_milliseconds(identity.changed_ns))
    return ':'.join((kind, *map(_legacy_number, fields)))


def _legacy_fingerprint(archive, verified, info, manifest):
    """Project the verified inventory onto 69194's inspectBackupArtifact receipt."""
    entries = {}
    # The verifier has already enforced bytewise order and a closed file
    # inventory. Node inserts prefixes on first visit, omitting empty folders.
    for relative in verified.manifest:
        prefix = ''
        for component in relative.split('/'):
            prefix = f'{prefix}/{component}' if prefix else component
            if prefix not in entries:
                entries[prefix] = _legacy_stat(verified.identities[prefix])
    control = lambda name, raw: {'identity': _legacy_stat(verified.identities[name]),
                                 'digest': sha256(raw).hexdigest()}
    payload = {'schemaVersion': 1, 'root': _legacy_stat(archive),
               'info': control('BACKUP-INFO.txt', info),
               'manifest': {**control('MANIFEST.sha256', manifest), 'parsed': True},
               'entries': list(entries.items())}
    serialized = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    return sha256(serialized).hexdigest()


def _metadata(raw, source, captured):
    if not raw.endswith(b'\n') or b'\r' in raw:
        _refuse()
    lines = raw.decode('utf-8').splitlines()
    if lines[0] != 'zeroOS data backup' or any('=' not in line for line in lines[1:]):
        _refuse()
    fields = _pairs([line.split('=', 1) for line in lines[1:]])
    if (fields.keys() != _LEGACY_FIELDS or fields['backupSchemaVersion'] not in ('2', '3')
            or fields['dataRoot'] != str(source) or fields['createdAt'] != captured
            or fields['captureMode'] != 'coherent-staging' or fields['scope'] != 'ZeroOS'
            or fields['excludedPaths'] != _LEGACY_EXCLUSIONS or fields['includedRuntime'] not in ('0', '1')
            or any(fields[key] != '1' for key in ('runtimeExcludedByDefault', 'modelsExcluded',
                                                  'sourceCheckoutExcluded', 'lifecycleMarkerExcluded'))):
        _refuse()


def _old_payload(verified):
    for name in (*verified.payload_directories, *verified.payload_files):
        if {'models', 'node_modules'}.intersection(name.split('/')) or name.lower().endswith(_LEGACY_SUFFIXES):
            _refuse()


def _match_identity(source, backup):
    live = identity_evidence(source)
    saved = identity_evidence(backup)
    if live is None or saved is None:
        _refuse()
    current, _ = live
    captured, restore = saved
    if ((current['storeId'], current['epoch']) != (captured['storeId'], captured['epoch'])
            or restore['operationId'] is None or restore['epoch'] != captured['epoch']):
        _refuse()


def require_69194_backup(selection, *, now=None):
    """Verify the completed 69194-format backup and return a comparable local proof.

    The verifier proves archive contents afresh and matches the original Backup
    receipt's filesystem fingerprint. The old format has no signed producer.
    """
    observed = now or datetime.now(timezone.utc)
    try:
        source = _directory(selection['root'])
        configuration = _directory(selection['configurationDirectory'])
        source_objects = _source_objects(source, configuration)
        status_file = configuration/'backup-status.json'
        raw_status = read_file(status_file, limit=_STATUS_LIMIT)
        status, name, captured, fingerprint = _record(raw_status, observed)
        parent = _directory(status.get('lastBackupFolder'))
        backup = _directory(str(parent/name))
        if any(path == backup or path in backup.parents or backup in path.parents
               for path in (source, configuration)):
            _refuse()
        archive_identity = inventory.Identity.from_stat(backup.lstat())
        verified, _ = inventory.verify_backup(backup)
        _old_payload(verified)
        fd = inventory._root_fd(backup)
        try:
            raw_info = inventory._read_regular(fd, 'BACKUP-INFO.txt', verified.identities['BACKUP-INFO.txt'], limit=8192)
            raw_manifest = inventory._read_regular(fd, 'MANIFEST.sha256',
                                                   verified.identities['MANIFEST.sha256'], limit=inventory.MANIFEST_LIMIT)
        finally:
            os.close(fd)
        _metadata(raw_info, source, status['capturedAt'])
        if _legacy_fingerprint(archive_identity, verified, raw_info, raw_manifest) != fingerprint:
            _refuse()
        _match_identity(source, backup/'ZeroOS')
        if (_directory(str(backup)) != backup or inventory.Identity.from_stat(backup.lstat()) != archive_identity
                or any(inventory.Identity.from_stat((backup/path).lstat()) != identity
                       for path, identity in verified.identities.items())
                or _source_objects(source, configuration) != source_objects
                or read_file(status_file, limit=_STATUS_LIMIT) != raw_status
                or (now or datetime.now(timezone.utc)) - _MAX_AGE > captured):
            _refuse()
        return RollbackBackupProof(sha256(raw_status).hexdigest(), sha256(raw_info).hexdigest(),
                                   tuple(sorted(verified.manifest.items())), source_objects, archive_identity,
                                   tuple(sorted(verified.identities.items())))
    except RollbackBackupRefusal:
        raise
    except (OSError, ValueError, TypeError, KeyError, OverflowError, RecursionError, inventory.InventoryError, PromotionError):
        _refuse()
