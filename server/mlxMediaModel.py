"""Offline loader view for release-qualified, administrator-selected media weights."""
from contextlib import ExitStack
from hashlib import sha256
import ctypes
import errno
import shutil
import json
import os
from pathlib import Path
import re
import stat
from tempfile import TemporaryDirectory

from omlx.modelPin import file_identity, snapshot_fingerprint


def unavailable():
    return ValueError('The selected media model changed or its files could not be verified.')


def _digest_pin(value):
    return isinstance(value, str) and re.fullmatch('[a-f0-9]{64}', value) is not None


def _local_transformer(profile, pins):
    """Only the values in the two catalogued 4-bit transformer shards may change."""
    headers = profile.get('localHeaders')
    if (profile['id'] not in ('flux2-klein-4b-4bit-mlx', 'z-image-turbo-4bit-mflux') or profile['role'] != 'image' or
            type(pins) is not list or len(pins) != 2 or not all(map(_digest_pin, pins)) or
            type(headers) is not list or len(headers) != 2):
        raise unavailable()
    files = {row['file']: row for row in profile['files']}
    overrides = {}
    for index, (pin, header) in enumerate(zip(pins, headers)):
        name = f'transformer/{index}.safetensors'
        if (name not in files or type(header) is not dict or set(header) != {'bytes', 'sha256'} or
                type(header['bytes']) is not int or not 0 < header['bytes'] <= 1024**2 or
                header['bytes'] + 8 >= files[name]['bytes'] or not _digest_pin(header['sha256'])):
            raise unavailable()
        overrides[name] = (pin, header)
    if all(files[name]['sha256'] == pin for name, (pin, _) in overrides.items()):
        raise unavailable()
    return overrides


def _check_header(copied, header, digest):
    # Never parse model-provided JSON or allocate from an untrusted declared length.
    count = header['bytes']
    prefix = copied.read(8)
    if prefix != count.to_bytes(8, 'little'):
        raise unavailable()
    data = copied.read(count)
    if len(data) != count or sha256(data).hexdigest() != header['sha256']:
        raise unavailable()
    digest.update(prefix)
    digest.update(data)


class MediaModelFiles:
    def _missing_error(self, error):
        # The bundled catalog and the private loader copy can fail too.
        root = getattr(self, 'root', None)
        if root is not None and error.filename:
            missing = Path(error.filename)
            if missing == root or root in missing.parents:
                return ValueError('Some model files are missing. Check the model folder in Settings → Models.')
        return unavailable()

    def __init__(self, selection):
        self.held = ExitStack()
        try:
            self._open(selection)
        except BaseException as error:
            self.close()
            if isinstance(error, (FileNotFoundError, NotADirectoryError)):
                raise self._missing_error(error) from None
            raise

    def _open(self, selection):
        fields = {'profile', 'name', 'modelPath', 'modelFingerprint'}
        if not isinstance(selection, dict) or set(selection) not in (fields, fields | {'localTransformer'}):
            raise unavailable()
        catalog = json.loads((Path(__file__).parent.parent/'shared/media-model-profiles.json').read_bytes())
        self.profile = next((p for p in catalog if p['id']==selection['profile']), None)
        if self.profile is None or not _digest_pin(selection['modelFingerprint']):
            raise unavailable()
        local = {}
        if 'localTransformer' in selection:
            if not all(isinstance(selection[k], str) for k in fields):
                raise unavailable()
            local = _local_transformer(self.profile, selection['localTransformer'])
        root = self.root = Path(selection['modelPath'])
        if not root.is_absolute() or root.resolve(strict=True) != root:
            raise unavailable()
        self.selection = selection.copy()
        self.directories = {}
        self.opened = []
        self.path = Path(self.held.enter_context(TemporaryDirectory(prefix='zeroos-media-model-'))).resolve()
        expected = self.profile['files']
        rootstat=root.lstat()
        if not stat.S_ISDIR(rootstat.st_mode): raise unavailable()
        self.directories[root] = rootstat
        repo = root.parent.parent
        snapshot = root.parent.name == 'snapshots' and re.fullmatch('[a-f0-9]{40}',root.name) and repo.name.startswith('models--')
        if local:
            if root.parent.name == 'snapshots':
                raise unavailable()
            self.selection['localTransformer'] = list(selection['localTransformer'])
        # All named inputs visible to the loader come from this checked catalog. The
        # projection keeps the original untrusted directory and metadata loaders apart.
        for item in expected:
            name = item['file']
            leaf = root/name
            if leaf.parent not in self.directories:
                parent = leaf.parent
                if parent.parent != root or parent.resolve(strict=True) != parent: raise unavailable()
                info = parent.lstat()
                if not stat.S_ISDIR(info.st_mode) or info.st_dev != rootstat.st_dev: raise unavailable()
                self.directories[parent] = info
                (self.path/parent.name).mkdir(mode=0o700)
            source = leaf.lstat()
            link = os.readlink(leaf) if stat.S_ISLNK(source.st_mode) else ''
            target = leaf.resolve(strict=True)
            if link:
                if (not snapshot or os.path.isabs(link) or target.parent != repo/'blobs' or
                        not re.fullmatch(r'(?:[a-f0-9]{40}|[a-f0-9]{64})',target.name)):
                    raise unavailable()
            elif target != leaf: raise unavailable()
            fd = os.open(target, os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
            stream = self.held.enter_context(os.fdopen(fd,'rb'))
            opened = os.fstat(fd)
            if not stat.S_ISREG(opened.st_mode) or opened.st_dev != rootstat.st_dev or opened.st_size != item['bytes']:
                raise unavailable()
            # Clone the opened file into a private view. macOS resolves /.vol by
            # direct lookup only, so symlinks to its file IDs cannot serve loaders.
            view = self.path / name
            directory = os.open(view.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                clone = ctypes.CDLL(None, use_errno=True).fclonefileat
                if clone(fd, directory, os.fsencode(view.name), 0):
                    error = ctypes.get_errno()
                    if error not in (errno.ENOTSUP, errno.EXDEV, errno.ENOSYS):
                        raise OSError(error, os.strerror(error))
                    with view.open('xb') as destination:
                        shutil.copyfileobj(stream, destination, length=1024**2)
            finally:
                os.close(directory)
            expected_hash, header = local.get(name, (item['sha256'], None))
            digest = sha256()
            with view.open('rb') as copied:
                if local:
                    copy_identity = file_identity(os.fstat(copied.fileno()))
                if header is not None:
                    _check_header(copied, header, digest)
                for block in iter(lambda: copied.read(1024**2), b''):
                    digest.update(block)
            if digest.hexdigest() != expected_hash:
                raise unavailable()
            if not local:
                copy_identity = file_identity(view.lstat())
            self.opened.append((name, leaf, link, source, stream, opened, copy_identity))
        self.view_directories = {p:file_identity(p.lstat()) for p in
                                 [self.path, *(self.path/part.name for part in self.directories if part!=root)]}
        self.recheck()
        if self.profile['role']=='vision':
            observed=snapshot_fingerprint(str(root),approved_directory=not snapshot)
        else:
            digest=sha256()
            def add(*parts):
                for part in parts: digest.update(os.fsencode(str(part))+b'\0')
            for name,_,link,source,_,opened,_ in self.opened:
                add(name,link,*file_identity(source),*file_identity(opened))
            for folder,info in self.directories.items():
                add('' if folder==root else folder.name,*file_identity(info))
            observed=digest.hexdigest()
        if local:
            bound = '\0'.join(['zeroos-local-transformer-v1', self.profile['id'], observed, *self.selection['localTransformer']])
            observed = sha256(bound.encode('ascii')).hexdigest()
        if observed != selection['modelFingerprint']: raise unavailable()

    def recheck(self):
        try:
            self._recheck()
        except (FileNotFoundError, NotADirectoryError) as error:
            raise self._missing_error(error) from None

    def _recheck(self):
        for folder,prior in self.directories.items():
            if folder.resolve(strict=True)!=folder or file_identity(folder.lstat())!=file_identity(prior): raise unavailable()
        for folder,prior in self.view_directories.items():
            if file_identity(folder.lstat())!=prior: raise unavailable()
        for name,leaf,link,source,stream,opened,copy_identity in self.opened:
            if (file_identity(source)!=file_identity(leaf.lstat()) or
                file_identity(opened)!=file_identity(os.fstat(stream.fileno())) or
                file_identity(opened)!=file_identity(leaf.stat()) or
                copy_identity!=file_identity((self.path/name).lstat())): raise unavailable()

    def close(self):
        self.held.close()
