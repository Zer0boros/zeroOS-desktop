"""Private per-worker input and the held model inventory used by the direct MLX loader."""
import contextlib
import json
import os
from pathlib import Path
import re
import stat
import select
import time

from omlx.modelPin import file_identity, snapshot_fingerprint


def refused():
    return ValueError('A current bound model operation is required.')


def descriptor_ok(value):
    if (type(value) is not dict or set(value) != {'model','modelPath','modelSnapshot','modelFingerprint','locatorKind'}
            or any(type(element) is not str for element in value.values())):
        return False
    path = value['modelPath']
    return (0 < len(value['model']) <= 256 and len(path) <= 4096 and os.path.isabs(path) and '\0' not in path
            and re.fullmatch('[a-f0-9]{64}', value['modelFingerprint'])
            and re.fullmatch('[a-f0-9]{40}', value['modelSnapshot'])
            and (value['locatorKind']=='approved-directory' or value['locatorKind']=='hf-snapshot'
                 and os.path.basename(path)==value['modelSnapshot']))


def fingerprint(descriptor, inspect_file=None):
    return snapshot_fingerprint(descriptor['modelPath'], approved_directory=descriptor['locatorKind']=='approved-directory',
                                inspect_file=inspect_file)


def verify_current(descriptor, inspect_file=None):
    if fingerprint(descriptor, inspect_file) != descriptor['modelFingerprint']:
        raise ValueError('The approved model files changed or are unavailable.')


class PrivateModelPipe:
    """Bound an incomplete private frame without blocking worker cancellation or health indefinitely."""
    def __init__(self, fd):
        self.fd = fd
        self.buffer = bytearray()
        os.set_blocking(fd,False)

    def readline(self, limit):
        deadline = time.monotonic() + 2
        while b'\n' not in self.buffer:
            remaining = deadline - time.monotonic()
            if remaining<=0 or len(self.buffer)>=limit or not select.select([self.fd],[],[],remaining)[0]:
                raise refused()
            data = os.read(self.fd,limit-len(self.buffer))
            if not data:
                raise refused()
            self.buffer.extend(data)
        index = self.buffer.index(b'\n')+1
        line = bytes(self.buffer[:index])
        del self.buffer[:index]
        return line


class WorkerModelAdmission:
    """Only the runtime parent holds the writer. Grant order is the physical dispatch order."""
    def __init__(self, source):
        self.source = source
        self.media_enabled = False
        self.descriptor = self.epoch = None
        if source is not None:
            row = self.read()
            if (type(row) is not dict or set(row) != {'schema','epoch','runtime','model'}
                    or type(row['schema']) is not int or row['schema'] not in (1,2) or row['runtime']!='mlx-lm'
                    or type(row['epoch']) is not str
                    or not re.fullmatch('[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}',row['epoch'])
                    or not (descriptor_ok(row['model']) or row['schema']==2 and row['model'] is None)):
                raise refused()
            self.descriptor, self.epoch = row['model'], row['epoch']
            self.media_enabled = row['schema']==2

    def read(self):
        line = self.source.readline(16385)
        if not line.endswith(b'\n') or len(line)>16384:
            raise refused()
        return json.loads(line)

    def admit(self, request):
        op = request.get('op')
        if op in ('load_capability','vision','image') and self.media_enabled:
            role=request.get('capability') if op=='load_capability' else op
            identity=request.get('id')
            if role not in ('vision','image') or type(identity) is not str or not re.fullmatch(re.escape(self.epoch)+r':[1-9][0-9]{0,15}',identity):
                raise refused()
            grant=self.read()
            if (type(grant) is not dict or set(grant)!={'id','op','role','selection'} or
                (grant['id'],grant['op'],grant['role'])!=(identity,op,role) or type(grant['selection']) is not dict):
                raise refused()
            request['_bound_media_operation']=(self,identity,role,grant['selection'])
            return
        if op not in ('load','count_tokens','chat'):
            return
        identity = request.get('id')
        if self.descriptor is None or type(identity) is not str or not re.fullmatch(re.escape(self.epoch)+r':[1-9][0-9]{0,15}', identity):
            raise refused()
        grant = self.read()
        if grant != {'id':identity,'op':op,'batch':request.get('batch',False),'mode':request.get('mode','')}:
            raise refused()
        request['_bound_text_operation'] = (self, identity, op, request.get('batch',False),request.get('mode',''))

    def require_media(self, request, role):
        grant=request.get('_bound_media_operation')
        if type(grant) is not tuple or len(grant)!=4 or grant[:3]!=(self,request.get('id'),role):
            raise refused()
        return grant[3]

    def require(self, request, op):
        if (not self.descriptor or type(request) is not dict or type(request.get('_bound_text_operation')) is not tuple
                or request.get('op')!=op or request['_bound_text_operation']!=(self,request.get('id'),op,request.get('batch',False),request.get('mode',''))):
            raise refused()
        verify_current(self.descriptor)
        return self.descriptor


class HeldModelView:
    """Check the granted inventory against the exact descriptors held across eager loading."""
    def __init__(self, descriptor, held):
        self._descriptor = descriptor
        self._files = {}
        self._root = os.open(descriptor['modelPath'], os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        held.callback(os.close, self._root)
        root = os.fstat(self._root)
        self._device = root.st_dev
        self.path = Path('/.vol') / str(root.st_dev) / str(root.st_ino)

        def open_file(name, target, selected):
            fd = os.open(target, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            held.callback(os.close, fd)
            self._files[name] = fd
            self._check_file(name, target, selected)

        self._check_inventory(open_file)

    def _check_file(self, name, _target, selected):
        fd = self._files.get(name)
        if fd is None:
            raise refused()
        opened = os.fstat(fd)
        # snapshot_fingerprint has already validated each ordinary leaf or bounded HF blob link.
        if (not stat.S_ISREG(opened.st_mode) or opened.st_dev != self._device
                or file_identity(opened) != file_identity(selected)
                or file_identity(opened) != file_identity((self.path / name).stat())):
            raise refused()

    def _check_inventory(self, inspect_file):
        try:
            root = os.fstat(self._root)
            if (not os.path.samestat(root, self.path.stat())
                    or not os.path.samestat(root, os.stat(self._descriptor['modelPath'], follow_symlinks=False))):
                raise refused()
            verify_current(self._descriptor, inspect_file)
        except (OSError, ValueError):
            raise ValueError('The approved model files changed or are unavailable.') from None

    def recheck(self):
        self._check_inventory(self._check_file)


@contextlib.contextmanager
def model_loader_closure(descriptor):
    verify_current(descriptor)
    with contextlib.ExitStack() as held:
        yield HeldModelView(descriptor, held)
