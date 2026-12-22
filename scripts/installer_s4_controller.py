"""Private release build custody for one v4 compile, signing operation and staged ZER0."""
from contextlib import ExitStack
import fcntl
import os
from pathlib import Path
import stat
import shutil
import tempfile

import installer_s4_emitter as emitter
import key_helper_pin

_NEW = object()
_DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
_FILE = os.O_RDONLY | os.O_NOFOLLOW
_LEAF = 'zer0-key-helper'


class S4Controller:
    """This process directly launches the build tools. Nothing imports or resumes an observation."""
    def __init__(self, token):
        if token is not _NEW:
            raise TypeError('An admitted release build must start the controller.')
        self._scope = ExitStack()
        self._state = 'failed'

    def __init_subclass__(cls):
        raise TypeError('The release controller is final.')

    def __copy__(self):
        raise TypeError('Live build custody cannot be copied.')

    def __deepcopy__(self, memo):
        raise TypeError('Live build custody cannot be copied.')

    def __getstate__(self):
        raise TypeError('Live build custody cannot be serialized.')

    def __reduce_ex__(self, protocol):
        raise TypeError('Live build custody cannot be serialized.')

    @classmethod
    def begin(cls, plan, *, source_root, viewer, signing, source_checkpoint, attempt, viewer_build, approved_plan_sha256, signing_certificate_sha1):
        # This digest belongs to the independently admitted release input, outside the proposed plan.
        emitter.require(type(approved_plan_sha256) is str and emitter.digest(emitter.encoded(plan)) == approved_plan_sha256)
        emitter.require(type(signing_certificate_sha1) is str and emitter._hex(signing_certificate_sha1,40))
        data = emitter.plan_inputs(plan,signing,source_checkpoint,attempt,viewer_build)
        self = cls(_NEW)
        try:
            self._plan = data
            self._signing = signing
            self._signer = signing_certificate_sha1
            self._attempt = attempt
            self._pid = os.getpid()
            self._source = Path(source_root)
            self._viewer = Path(viewer)
            stage = self._viewer.parent
            emitter.require(self._source.resolve(strict=True) == self._source and self._source.is_dir()
                            and self._viewer.name == 'ZER0.app' and self._viewer.resolve(strict=True) == self._viewer)
            self._stage = os.open(stage,_DIR)
            self._scope.callback(os.close,self._stage)
            state = os.fstat(self._stage)
            emitter.require(state.st_uid == os.getuid() and stat.S_IMODE(state.st_mode) == 0o700)
            try:
                fcntl.flock(self._stage,fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise ValueError('Another live build owns the stage.') from None
            self._ancestors = [(stage,self._stage)]
            parent = self._stage
            cursor = stage
            for part in ('ZER0.app','Contents','Helpers'):
                parent = os.open(part,_DIR,dir_fd=parent)
                self._scope.callback(os.close,parent)
                cursor = cursor/part
                self._ancestors.append((cursor,parent))
            self._helpers = parent
            emitter.require(not os.listdir(self._helpers))
            self._work = Path(tempfile.mkdtemp(prefix='.s4-helper-',dir=stage))
            self._work_fd = os.open(self._work,_DIR)
            self._scope.callback(os.close,self._work_fd)
            self._work_present = True
            self._scope.callback(self._cleanup_work)
            self._state = 'admitted'
            self._bound()
            return self
        except BaseException:
            self.close()
            raise

    def _bound(self):
        emitter.require(self._pid == os.getpid() and self._state not in ('failed','terminal'))
        root = os.fstat(self._stage)
        emitter.require(root.st_uid == os.getuid() and stat.S_IMODE(root.st_mode) == 0o700)
        if self._work_present:
            emitter.require(os.path.samestat(self._work.lstat(),os.fstat(self._work_fd)))
        for path,fd in self._ancestors:
            emitter.require(path.resolve(strict=True) == path and os.path.samestat(path.lstat(),os.fstat(fd)))

    def _cleanup_work(self):
        if not self._work_present or self._pid != os.getpid():
            return
        try:
            if (os.path.samestat(self._work.parent.lstat(),os.fstat(self._stage))
                    and os.path.samestat(self._work.lstat(),os.fstat(self._work_fd))):
                shutil.rmtree(self._work)
        except FileNotFoundError:
            pass
        self._work_present = False

    def _leaf_fd(self):
        fd = os.open(_LEAF,_FILE,dir_fd=self._work_fd)
        try:
            info = os.fstat(fd)
            emitter.require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_mode & stat.S_IXUSR)
            return fd
        except BaseException:
            os.close(fd)
            raise

    def compile(self):
        try:
            self._bound()
            emitter.require(self._state == 'admitted')
            emitter.staged_sources(self._source,self._work,self._plan)
            emitter.compile_output(self._work,self._plan)
            self._bound()
            fd = self._leaf_fd()
            try:
                self._compile_stat = os.fstat(fd)
                self._compiled = emitter.read_fd(fd,key_helper_pin.MAX_HELPER)
            finally:
                os.close(fd)
            from installer_s4_continuity import verify_continuity
            verify_continuity(self._compiled,self._compiled,self._compiled)
            self._state = 'compiled'
        except BaseException:
            self.close()
            raise

    def sign(self):
        published = None
        try:
            self._bound()
            emitter.require(self._state == 'compiled')
            from installer_s4_continuity import verify_continuity
            fd = self._leaf_fd()
            try:
                before = emitter.read_fd(fd,key_helper_pin.MAX_HELPER)
                emitter.require(os.path.samestat(self._compile_stat,os.fstat(fd)) and before == self._compiled)
            finally:
                os.close(fd)
            self._bound()
            emitter.sign_output(self._work,self._plan,self._signing,self._signer)
            self._bound()
            fd = self._leaf_fd()
            try:
                raw = emitter.read_fd(fd,key_helper_pin.MAX_HELPER)
                verify_continuity(self._compiled,before,raw)
                digest = emitter.signed_leaf(fd,raw,self._signing)
                signed = os.fstat(fd)
                emitter.require(digest == emitter.digest(raw) and os.path.samestat(signed,(self._work/_LEAF).lstat()))
                os.link(_LEAF,_LEAF,src_dir_fd=self._work_fd,dst_dir_fd=self._helpers,follow_symlinks=False)
                published = signed
                emitter.require(os.path.samestat(signed,os.stat(_LEAF,dir_fd=self._helpers,follow_symlinks=False)))
                os.unlink(_LEAF,dir_fd=self._work_fd)
                emitter.require(os.fstat(fd).st_nlink == 1)
            finally:
                os.close(fd)
            self._cleanup_work()
            self._bound()
            self._signed_sha = digest
            self._signed_stat = signed
            self._compiled = None
            self._state = 'signer-completed'
        except BaseException:
            if published is not None:
                try:
                    current = os.stat(_LEAF,dir_fd=self._helpers,follow_symlinks=False)
                    if os.path.samestat(current,published):os.unlink(_LEAF,dir_fd=self._helpers)
                except FileNotFoundError:
                    pass
            self.close()
            raise

    def result_for(self, controller, viewer, signing, attempt):
        """The signer result belongs to this controller, viewer and attempt. Stage 6 reopens its journal evidence."""
        emitter.require(type(controller) is S4Controller and controller is self and self._state == 'signer-completed'
                        and Path(viewer) == self._viewer and signing == self._signing and attempt == self._attempt)
        self._bound()
        fd = os.open(_LEAF,_FILE,dir_fd=self._helpers)
        try:
            emitter.require(os.path.samestat(os.fstat(fd),self._signed_stat)
                            and emitter.digest(emitter.read_fd(fd,key_helper_pin.MAX_HELPER)) == self._signed_sha)
        finally:
            os.close(fd)
        return self._plan['helperGeneration'], self._plan['minimumPeerBuild'], self._signed_sha

    def close(self):
        self._state = 'terminal'
        self._compiled = None
        self._scope.close()

    def __enter__(self):
        self._bound()
        return self

    def __exit__(self, *exc):
        self.close()
