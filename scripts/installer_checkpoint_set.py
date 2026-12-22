"""Volume-aware snapshots for fixed installer recovery slots."""
from __future__ import annotations

from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import stat

from backup_inventory import _rename_restore_exclusive
from installer_component_artifacts import fingerprint, stable_file, valid_digest
from installer_transaction import _sync, _write
from installer_fixture_scope import maintenance_test_root
from installer_checkpoint_walk import _SEGMENT_SIZE, stage_provenance, walk


_TRANSACTION=re.compile(r'[a-zA-Z0-9-]{1,96}\Z')
_ROLES=('data','config')
_DIR=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW
_SLOT_FIELDS={'live','operation','parentID','operationID','originalID','snapshotID','proof','state'}
_PROOF_FIELDS={'digest','manifest','entries','excluded','cloned','copied','hardlinks'}
WITNESS_WARNINGS=('trust-changed','vpn-changed','witness-unavailable')


def _stat_id(item):
    return [item.st_dev,item.st_ino]


def _identity(path,*,private=False):
    item=path.lstat()
    if (not stat.S_ISDIR(item.st_mode) or item.st_uid!=os.getuid() or item.st_mode&0o022
            or private and stat.S_IMODE(item.st_mode)!=0o700 or path.resolve(strict=True)!=path):
        raise ValueError('A selected checkpoint folder is no longer private and canonical.')
    return _stat_id(item)


def _slot(path):
    if not os.path.lexists(path):
        return None
    return _identity(path)


def _id_value(value):
    return isinstance(value,list) and len(value)==2 and all(type(item) is int and item>0 for item in value)


def _witness(value):
    if (not isinstance(value,dict) or set(value)!={'trust','vpn'}
            or any(not valid_digest(digest) for digest in value.values())):
        raise ValueError('The checkpoint witness must have exactly the two approved digests.')
    return dict(value)


class WitnessRefusal(ValueError):
    def __init__(self,warnings):
        self.warnings=warnings
        super().__init__('The disposable trust or VPN witness changed or is unavailable.')


def observe_witness(read_witness,expected):
    """Project only witness differences; checkpoint and slot failures stay separate."""
    reference=_witness(expected)
    try:
        actual=_witness(read_witness())
    except Exception:
        # Witness custody is outside the restore writer. A failed observation
        # must not strand verified old data under the new application.
        return ('witness-unavailable',)
    return tuple(f'{key}-changed' for key in ('trust','vpn') if actual[key]!=reference[key])


def verify_witness(read_witness,expected):
    warnings=observe_witness(read_witness,expected)
    if warnings:
        raise WitnessRefusal(warnings)


def _quiet(assert_quiet):
    # The engine owns process retirement, admission, lifecycle and the lock.
    if assert_quiet() is False:
        raise ValueError('The selected disposable roots are busy.')


@contextmanager
def _folder(path,expected):
    fd=os.open(path,_DIR)
    try:
        item=os.fstat(fd)
        if _stat_id(item)!=expected or _identity(path)!=expected:
            raise ValueError('A checkpoint rename parent was replaced.')
        yield fd
    finally:
        os.close(fd)


def _move(source,target,expected,source_parent,target_parent,assert_quiet):
    _quiet(assert_quiet)
    with _folder(source.parent,source_parent) as entry, _folder(target.parent,target_parent) as output:
        item=os.stat(source.name,dir_fd=entry,follow_symlinks=False)
        if not stat.S_ISDIR(item.st_mode) or _stat_id(item)!=expected:
            raise ValueError('A checkpoint rename source was replaced.')
        _rename_restore_exclusive(entry,source.name,output,target.name)
        os.fsync(entry);os.fsync(output)


def _manifest(root,record):
    segments=(record['entries']+_SEGMENT_SIZE-1)//_SEGMENT_SIZE
    success=hashlib.sha256()
    for i in range(segments):
        manifest=root/f'{i:08x}.ndjson'
        fd=os.open(manifest,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        with os.fdopen(fd,'rb') as stream:
            info=os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_uid!=os.getuid() or info.st_nlink!=1
                    or stat.S_IMODE(info.st_mode)!=0o600 or info.st_size==0):
                raise ValueError('A checkpoint manifest segment is not a private file.')
            digest=hashlib.sha256()
            count=0;remaining=info.st_size
            while remaining:
                block=stream.read(min(remaining,1024*1024))
                if not block:
                    raise ValueError('A checkpoint manifest segment was truncated.')
                digest.update(block);count+=block.count(b'\n');remaining-=len(block)
            if count!=min(_SEGMENT_SIZE,record['entries']-i*_SEGMENT_SIZE) or fingerprint(info)!=fingerprint(os.fstat(fd)):
                raise ValueError('A checkpoint manifest segment changed.')
        with stable_file(root/f'{i:08x}.sha256',65,size=65) as (signature,_):
            if signature.read()!=digest.hexdigest().encode()+b'\n':
                raise ValueError('A checkpoint manifest segment changed.')
        success.update(digest.digest())
    if success.hexdigest()!=record['manifest']:
        raise ValueError('The checkpoint manifest differs from its sealed digest.')


def _scan(tree,operation,*,allow_special=False,copy_stamp=None,identity=None,operation_id=None,walker=None,check=None):
    options={} if check is None else {'check':check}
    proof=(walker or walk)(tree,scratch=operation,copy_stamp=copy_stamp,identities={'source':identity,'scratch':operation_id},**options)
    if proof['excluded'] and not allow_special:
        raise ValueError('A sealed checkpoint contains an unexpected special filesystem object.')
    return proof


class _LegacyCheckpointSlots:
    def identity(self, path, **flags):
        return _identity(path, **flags)

    def slot(self, path):
        return _slot(path)

    def folder(self, path, expected):
        return _folder(path, expected)

    def move(self, *arguments):
        return _move(*arguments)

    def walk(self, tree, **options):
        return walk(tree, **options)

    def scan(self, tree, operation, **options):
        return _scan(tree, operation, **options)

    def write(self, path, body):
        _write(path, body)


class _EnrolledCheckpointSlots:
    def __init__(self, records):
        self.records = records
        self.receipt_scope = None

    def identity(self, path, *, private=False):
        # Preserve existing canonical path, directory type, ownership and permission restrictions.
        transient = _identity(path, private=private)
        with self._descriptor(path, transient) as fd:
            return self.records.volume.identity(fd)

    @contextmanager
    def _descriptor(self, path, transient):
        fd = os.open(path, _DIR)
        try:
            info = os.fstat(fd)
            if (_stat_id(info) != transient or not os.path.samestat(info, path.lstat())
                    or self.records.volume.identity(fd) != self.records.volume.identity_at(path)):
                raise ValueError('The opened checkpoint location differs from the selected directory.')
            yield fd
        finally:
            os.close(fd)

    def slot(self, path):
        if not os.path.lexists(path):
            # Distinguish an absent leaf from a missing, symlinked or foreign parent.
            if self.records.volume.identity_at(path) is not None:
                raise ValueError('The expected empty checkpoint slot changed.')
            return None
        return self.identity(path)

    @contextmanager
    def folder(self, path, expected):
        with self._descriptor(path, _identity(path)) as fd:
            if self.records.volume.identity(fd) != expected:
                raise ValueError('A checkpoint rename parent was replaced.')
            yield fd

    def move(self, source, target, expected, source_parent, target_parent, assert_quiet):
        _quiet(assert_quiet)
        with self.folder(source.parent, source_parent) as entry, self.folder(target.parent, target_parent) as output:
            child = os.open(source.name, _DIR, dir_fd=entry)
            try:
                if (self.records.volume.identity(child) != expected
                        or not os.path.samestat(os.fstat(child), os.stat(source.name, dir_fd=entry, follow_symlinks=False))):
                    raise ValueError('The selected checkpoint rename source changed.')
                _rename_restore_exclusive(entry, source.name, output, target.name)
                os.fsync(entry)
                os.fsync(output)
            finally:
                os.close(child)

    def walk(self, tree, **options):
        expected = options.pop('identities', {})
        slots = {'source': tree, 'scratch': options['scratch'],
                 'manifest': options.get('manifest'), 'destination': options.get('destination')}
        transient = {}
        for role, path in slots.items():
            if path is None:
                continue
            # The descriptor walker compares transient device numbers during this call only.
            with self._descriptor(path, _identity(path)) as fd:
                if expected.get(role) is not None and self.records.volume.identity(fd) != expected[role]:
                    raise ValueError('A selected checkpoint walk directory changed.')
                transient[role] = _stat_id(os.fstat(fd))
        return walk(tree, identities=transient, **options)

    def scan(self, tree, operation, **options):
        return _scan(tree, operation, walker=self.walk, **options)

    def _scope(self, path):
        scope = self.records.scope('checkpoint', path)
        if self.receipt_scope is None:
            self.receipt_scope = scope
        if scope != self.receipt_scope:
            raise ValueError('The selected checkpoint receipt storage changed.')
        return scope

    def write(self, path, body):
        self.records.write(path, body, self._scope(path))

    def decode(self, raw):
        return self.records.decode(self._scope(self.records.checkpoint_path), raw)


def checkpoint_binding_digest(record):
    """Fingerprint the authenticated checkpoint's immutable fields using its original encoding."""
    immutable = {**record, 'slots': {
        role: {key: value for key, value in slot.items() if key != 'state'}
        for role, slot in record['slots'].items()
    }}
    return hashlib.sha256(json.dumps(immutable, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


class CheckpointSet:
    """Fixed-scope checkpoint and replay. Call with the engine lock held."""
    def __init__(self,root,transaction,*,data=None,configuration=None,records=None):
        root=maintenance_test_root(root)
        self._configure(root,transaction,data,configuration,installed=False,records=records)

    @classmethod
    def for_installed_selection(cls, support, transaction, *, data, configuration, records=None):
        """Use only locations from the signed issuer's authenticated selection."""
        support=Path(support)
        if support.name!='zeroOS' or support.parent.name!='Application Support':
            raise ValueError('A verified installation support folder is required.')
        instance=cls.__new__(cls)
        instance._configure(support/'installer-cutover',transaction,data,configuration,installed=True,records=records)
        return instance

    def _configure(self,root,transaction,data,configuration,*,installed,records=None):
        if not isinstance(transaction,str) or not _TRANSACTION.fullmatch(transaction):
            raise ValueError('A valid disposable transaction identifier is required.')
        if records is not None and (records.root != root or records.transaction != transaction):
            raise ValueError('This checkpoint belongs to a different enrolled transaction.')
        self.storage = _LegacyCheckpointSlots() if records is None else _EnrolledCheckpointSlots(records)
        if records is not None:
            self._decode_record = self.storage.decode
        self.root=root
        self.root_id=self.storage.identity(root,private=True)
        self.transaction=transaction
        self.history=root/'checkpoints'/transaction if records is None else records.checkpoint_path.parent
        self.receipt=self.history/'receipt.json'
        self.installed=installed
        choices={'data':Path(data) if data is not None else root/'data',
                 'config':Path(configuration) if configuration is not None else root/'config'}
        for directory in choices.values():
            if (not directory.is_absolute() or '..' in directory.parts or (not installed and root not in directory.parents)
                    or self.history.parent in (directory,*directory.parents)
                    or root in (directory,*directory.parents) and installed
                    or directory in root.parents
                    or any(part.startswith('.zeroos-maintenance-') for part in directory.parts)
                    or directory.parent.resolve(strict=True)!=directory.parent):
                raise ValueError('Checkpoint roots must be real selected locations in the selected scope.')
        left,right=choices.values()
        if left==right or left in right.parents or right in left.parents:
            raise ValueError('The selected data and configuration roots overlap.')
        self.locations=choices

    def _operation(self,role):
        return self.locations[role].parent/f'.zeroos-maintenance-{self.transaction}-{role}'

    def _label(self, path):
        if self.installed:
            return hashlib.sha256(os.fsencode(path)).hexdigest()
        return str(path.relative_to(self.root))

    _decode_record = staticmethod(json.loads)

    def _load(self):
        if (self.storage.identity(self.root,private=True)!=self.root_id
                or self.storage.identity(self.history.parent,private=True)[0]!=self.root_id[0]
                or self.storage.identity(self.history,private=True)[0]!=self.root_id[0]):
            raise ValueError('The checkpoint receipt folder changed.')
        with stable_file(self.receipt,65536) as (stream,size):
            item=os.fstat(stream.fileno())
            if item.st_uid!=os.getuid() or stat.S_IMODE(item.st_mode)!=0o600:
                raise ValueError('The checkpoint receipt is not private.')
            record=self._decode_record(stream.read(size))
        if (not isinstance(record,dict) or set(record)!={'schema','transaction','root','witness','slots'}
                or type(record['schema']) is not int or record['schema']!=1 or record['transaction']!=self.transaction
                or record['root']!=self.root_id or not isinstance(record['slots'],dict) or set(record['slots'])!=set(_ROLES)):
            raise ValueError('The sealed checkpoint receipt is invalid.')
        _witness(record['witness'])
        for role,slot in record['slots'].items():
            live,operation=self.locations[role],self._operation(role)
            if (not isinstance(slot,dict) or set(slot)!=_SLOT_FIELDS or slot['live']!=self._label(live)
                    or slot['operation']!=self._label(operation)
                    or slot['state'] not in ('sealed','restoring','restored')):
                raise ValueError('The checkpoint slot is invalid.')
            ids=[slot[name] for name in ('parentID','operationID','originalID','snapshotID')]
            if (any(not _id_value(value) for value in ids) or len({tuple(value) for value in ids})!=4
                    or len({value[0] for value in ids})!=1):
                raise ValueError('The checkpoint slot identities are invalid.')
            proof=slot['proof']
            if (not isinstance(proof,dict) or set(proof)!=_PROOF_FIELDS
                    or not valid_digest(proof['digest']) or not valid_digest(proof['manifest'])
                    or any(type(proof[key]) is not int or proof[key]<0 for key in _PROOF_FIELDS-{'digest','manifest'})
                    or proof['entries']<1 or proof['excluded']>=proof['entries']):
                raise ValueError('The sealed checkpoint content receipt is invalid.')
        return record

    @staticmethod
    def _summary(record):
        return {role:dict(record['slots'][role]['proof']) for role in _ROLES}

    def binding(self, *, originals=None):
        """Pin the immutable checkpoint identities and digests across replay."""
        record=self._load()
        if originals is not None and any(slot['originalID']!=originals.get(role)
                                         for role,slot in record['slots'].items()):
            raise ValueError('The checkpoint never sealed the approved original directories.')
        for role,slot in record['slots'].items():
            if slot['state']=='sealed':
                self._frontier(slot,role)
        return checkpoint_binding_digest(record)

    def verify_witness(self,read_witness):
        record=self._load()
        verify_witness(read_witness,record['witness'])
        return dict(record['witness'])

    def prepare(self,*,assert_quiet,read_witness,expected_witness):
        """Seal private snapshots of both local roots before any publication."""
        _quiet(assert_quiet)
        witness=_witness(expected_witness)
        verify_witness(read_witness,witness)
        if self.storage.identity(self.root,private=True)!=self.root_id:
            raise ValueError('The disposable checkpoint root changed.')
        self.history.parent.mkdir(mode=0o700,exist_ok=True)
        self.storage.identity(self.history.parent,private=True)
        self.history.mkdir(mode=0o700)
        slots={}
        staged=[]
        for role in _ROLES:
            _quiet(assert_quiet)
            live,operation=self.locations[role],self._operation(role)
            parent_id,live_id=self.storage.identity(live.parent),self.storage.identity(live)
            if parent_id[0]!=live_id[0]:
                raise ValueError('A mount root needs a selected folder beneath it.')
            operation.mkdir(mode=0o700)
            operation_id=self.storage.identity(operation,private=True)
            snapshot,manifest=operation/'snapshot',operation/'manifest'
            snapshot.mkdir(mode=0o700);manifest.mkdir(mode=0o700)
            snapshot_id=self.storage.identity(snapshot,private=True)
            manifest_id=self.storage.identity(manifest,private=True)
            with self.storage.folder(operation,operation_id) as fd:
                copy_stamp=stage_provenance(fd)
            identities={'source':live_id,'scratch':operation_id,'destination':snapshot_id,'manifest':manifest_id}
            proof=self.storage.walk(live,scratch=operation,destination=snapshot,manifest=manifest,copy_stamp=copy_stamp,identities=identities)
            copied=self.storage.scan(snapshot,operation,copy_stamp=copy_stamp,identity=snapshot_id,operation_id=operation_id)
            comparison=proof.pop('copyComparison',None)
            if copied['digest']!=proof['digest'] and (comparison is None or copied.get('copyComparison')!=comparison):
                raise ValueError('The checkpoint copy differs from the stopped root.')
            after=self.storage.scan(live,operation,allow_special=True,identity=live_id,operation_id=operation_id)
            if any(after[key]!=proof[key] for key in ('digest','entries','excluded')) or self.storage.identity(live)!=live_id:
                raise ValueError('The stopped source changed before the checkpoint was sealed.')
            _manifest(manifest,proof)
            # Recovery binds the exact staged inode metadata, including its
            # native stamp. Only the cross-copy comparison permits reissue.
            proof['digest']=copied['digest']
            _sync(manifest);_sync(operation);_sync(live.parent)
            slots[role]={'live':self._label(live),'operation':self._label(operation),
                         'parentID':parent_id,'operationID':operation_id,'originalID':live_id,
                         'snapshotID':snapshot_id,'proof':proof,'state':'sealed'}
            staged.append((operation,operation_id,snapshot_id,manifest_id,copy_stamp))
        _quiet(assert_quiet)
        verify_witness(read_witness,witness)
        for operation,operation_id,snapshot_id,manifest_id,copy_stamp in staged:
            with self.storage.folder(operation,operation_id) as fd:
                if (self.storage.identity(operation/'snapshot')!=snapshot_id
                        or self.storage.identity(operation/'manifest',private=True)!=manifest_id
                        or stage_provenance(fd)!=copy_stamp):
                    raise ValueError('A checkpoint stage changed before sealing.')
        record={'schema':1,'transaction':self.transaction,'root':self.root_id,'witness':witness,'slots':slots}
        self.storage.write(self.receipt,record);_sync(self.history.parent);_sync(self.root)
        return self._summary(record)

    def _frontier(self,slot,role):
        live,operation=self.locations[role],self._operation(role)
        if self.storage.identity(live.parent)!=slot['parentID'] or self.storage.identity(operation,private=True)!=slot['operationID']:
            raise ValueError('A checkpoint parent changed before recovery.')
        snapshot,failed=operation/'snapshot',operation/'failed'
        known=((slot['originalID'],slot['snapshotID'],None),
               (None,slot['snapshotID'],slot['originalID']),
               (slot['snapshotID'],None,slot['originalID']))
        observed=tuple(self.storage.slot(path) for path in (live,snapshot,failed))
        if observed not in known:
            raise ValueError('A checkpoint slot is missing or contains an unknown folder.')
        position=known.index(observed)
        if slot['state']=='sealed' and position!=0 or slot['state']=='restored' and position!=2:
            raise ValueError('The checkpoint slots are outside the recorded recovery frontier.')
        return position

    @contextmanager
    def configuration_restore_directories(self, expected_binding):
        """Keep both journal-bound config directories open across restore publication."""
        record = self._load()
        if checkpoint_binding_digest(record) != expected_binding:
            raise ValueError('The configuration checkpoint differs from the authenticated journal.')
        slot = record['slots']['config']
        position = self._frontier(slot, 'config')
        operation, live = self._operation('config'), self.locations['config']
        original = live if position == 0 else operation/'failed'
        restored = live if position == 2 else operation/'snapshot'
        with self.storage.folder(original, slot['originalID']) as source, self.storage.folder(restored, slot['snapshotID']) as target:
            if self._frontier(slot, 'config') != position:
                raise ValueError('The configuration restore frontier changed.')
            yield ((original, source), (restored, target))

    def restore(self,*,assert_quiet):
        """Restore a sealed data slot, then its configuration. Preserve failed trees."""
        _quiet(assert_quiet)
        record=self._load()
        observed={role:self._frontier(record['slots'][role],role) for role in _ROLES}
        if observed['config']!=0 and observed['data']!=2:
            raise ValueError('Configuration recovery cannot precede data recovery.')
        for role in _ROLES:
            slot=record['slots'][role]
            live,operation=self.locations[role],self._operation(role)
            position=observed[role]
            snapshot,failed=operation/'snapshot',operation/'failed'
            self.storage.identity(operation/'manifest',private=True)
            _manifest(operation/'manifest',slot['proof'])
            if self.storage.scan(live if position==2 else snapshot,operation)['digest']!=slot['proof']['digest']:
                raise ValueError('A sealed checkpoint changed before recovery.')
        for role in _ROLES:
            slot=record['slots'][role]
            live,operation=self.locations[role],self._operation(role)
            position=self._frontier(slot,role)
            if slot['state']=='restored':
                continue
            slot['state']='restoring';self.storage.write(self.receipt,record)
            snapshot,failed=operation/'snapshot',operation/'failed'
            if position==0:
                self.storage.move(live,failed,slot['originalID'],slot['parentID'],slot['operationID'],assert_quiet)
            if position<2:
                if self._frontier(slot,role)!=1:
                    raise ValueError('A checkpoint slot changed before restore publication.')
                self.storage.move(snapshot,live,slot['snapshotID'],slot['operationID'],slot['parentID'],assert_quiet)
            if self._frontier(slot,role)!=2 or self.storage.scan(live,operation)['digest']!=slot['proof']['digest']:
                raise ValueError('The restored checkpoint failed verification.')
            slot['state']='restored';self.storage.write(self.receipt,record)
        return self._summary(record)
