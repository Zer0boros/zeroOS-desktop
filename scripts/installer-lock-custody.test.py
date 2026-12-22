"""Bounded local tests. No launchd, signing, production paths, or data."""
import array
from contextlib import ExitStack
import fcntl
import os
from pathlib import Path
import socket
import struct
import tempfile
from time import monotonic
import unittest
from unittest.mock import patch

import installer_lock_custody as custody
from installer_maintenance_transport import ProofError, _canonical


class LockCustodyTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='zeroos-maintenance-test-lock-',dir='/private/tmp')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.release = 'a'*64
        (self.root/'config').mkdir(mode=0o700)
        for directory in ('releases','releases/'+self.release,'releases/'+self.release+'/.zeroos-runtime'):
            (self.root/directory).mkdir(mode=0o700)
        self.paths = custody.paths_for(self.root,[self.release])
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.held = {}
        for role, path in self.paths.items():
            fd=self.open(path,os.O_CREAT | os.O_EXCL)
            fcntl.flock(fd,fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.held[role]=fd

    def open(self, path, flags=0):
        fd=os.open(path,flags | os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC,0o600)
        self.stack.callback(os.close,fd)
        return fd

    def test_only_the_actual_flock_description_qualifies(self):
        first=custody._inventory(self.root,self.held,self.paths)
        duplicates={role:os.dup(fd) for role,fd in self.held.items()}
        for fd in duplicates.values():
            self.stack.callback(os.close,fd)
        self.assertEqual(custody._inventory(self.root,duplicates,self.paths),first)
        independent={role:self.open(path) for role,path in self.paths.items()}
        with self.assertRaises(ProofError):
            custody._inventory(self.root,independent,self.paths)

    def test_previously_shared_lock_cannot_be_upgraded(self):
        fd=self.held['identity']
        fcntl.flock(fd,fcntl.LOCK_SH | fcntl.LOCK_NB)
        with self.assertRaises(ProofError):
            custody._inventory(self.root,self.held,self.paths)

    def test_replaced_path_or_repeated_release_refuses(self):
        with self.assertRaises(ProofError):
            custody.paths_for(self.root,[self.release,self.release])
        path=self.paths['identity']
        path.rename(path.with_name('retained.lock'))
        self.open(path,os.O_CREAT | os.O_EXCL)
        with self.assertRaises(ProofError):
            custody._inventory(self.root,self.held,self.paths)

    def test_unexpected_rights_are_closed_without_becoming_inheritable(self):
        a,b=socket.socketpair()
        with a,b:
            frames=custody._RightsFrames(b)
            value=_canonical({'hello':['pathless']})
            wire=struct.pack('!I',len(value))+value
            original=self.held['identity']
            before=len(os.listdir('/dev/fd'))
            a.sendmsg([wire],[(socket.SOL_SOCKET,socket.SCM_RIGHTS,array.array('i',[original]))])
            with self.assertRaises(ProofError):
                frames.receive(monotonic()+1)
            self.assertEqual(len(os.listdir('/dev/fd')),before)
            self.assertTrue(os.fstat(original).st_nlink)

    def test_a_malformed_mac_rejects_offer_and_closes_every_received_descriptor(self):
        a,b=socket.socketpair()
        with a,b:
            left,right=custody._RightsFrames(a),custody._RightsFrames(b)
            ctx=('a'*32,'b'*32,'c'*64)
            session=custody._Session(right,'peer',ctx,'d'*64,b'e'*32,1)
            row=session.seal('offer',{'inventory':None},None)
            row['mac']='f'*64
            before=len(os.listdir('/dev/fd'))
            left.offer(row,list(self.held.values()),monotonic()+1)
            with patch.object(custody,'_kernel_peer',return_value='peer'):
                with self.assertRaises(ProofError):
                    session.read('offer',None,count=len(self.held))
            self.assertEqual(len(os.listdir('/dev/fd')),before)


if __name__=='__main__':
    unittest.main()
