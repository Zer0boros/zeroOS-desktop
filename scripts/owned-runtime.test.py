"""Native resolver/command qualification; controlled entries, no installed launcher."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import unittest
from unittest import mock
import launcher

SHA = '27db838bb204ef7c21df2931f5656e4c8fb32e6e947f363a402b49714d32b5b1'
class OwnedRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix='runtime-', dir=os.environ['TMPDIR']))
        self.node = self.root / 'runtime/node/bin/node'
        self.node.parent.mkdir(parents=True)
        shutil.copyfile(os.environ['ZEROOS_RUNTIME_TEST_INPUT'], self.node)
        self.node.chmod(0o755)
        self.manifest = dict(schema=1, version='v24.19.0', platform='darwin', architecture='arm64', sha256=SHA, executable='runtime/node/bin/node')
        self.write_manifest()
        (self.root / 'scripts').mkdir()
        (self.root / 'node_modules/tsx/dist').mkdir(parents=True)
        (self.root / 'node_modules/tsx/dist/loader.mjs').write_text('')
        (self.root / 'scripts/startup-preload.cjs').write_text('')
        (self.root / 'scripts/startup-entry.mjs').write_text("import fs from 'node:fs';import crypto from 'node:crypto';console.log(JSON.stringify({role:process.argv[2],execPath:process.execPath,version:process.version,sha256:crypto.createHash('sha256').update(fs.readFileSync(process.execPath)).digest('hex')}));")
    def write_manifest(self):
        (self.root / 'runtime-manifest.json').write_text(json.dumps(self.manifest))
    def launch(self, root, env):
        records = []
        with (root / 'test.lock').open('a') as lock, socket.socket() as sock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            sock.bind(('127.0.0.1', 0))
            for role, args in launcher.launch_commands(root, launcher.resolve_owned_node(root)):
                record = json.loads(subprocess.check_output(args, env=env, text=True, cwd=root))
                self.assertEqual(record, dict(role=role, execPath=str(root / 'runtime/node/bin/node'), version='v24.19.0', sha256=SHA))
                records.append(record)
        print(json.dumps(dict(kind='R21_CONTROLLED_LAUNCH', root=str(root), records=records)))
    def test_no_node_on_path(self):
        self.launch(self.root, {**os.environ, 'PATH':'/usr/bin:/bin', 'NODE_OPTIONS':''})
    def test_different_node_never_invoked(self):
        other = self.root / 'other'; other.mkdir(); marker = other / 'invoked'
        fake = other / 'node'; fake.write_text('#!/bin/sh\ntouch "'+str(marker)+'"\nexec "'+os.environ['ZEROOS_RUNTIME_TEST_OTHER']+'" "$@"\n'); fake.chmod(0o755)
        self.launch(self.root, {**os.environ, 'PATH':str(other)+':/usr/bin:/bin', 'NODE_OPTIONS':''})
        self.assertFalse(marker.exists())
    def test_relocated_release(self):
        moved = self.root.with_name(self.root.name+'-moved'); self.root.rename(moved)
        self.launch(moved, {**os.environ, 'PATH':'/usr/bin:/bin', 'NODE_OPTIONS':''})
    def refuse_main(self, reason):
        with mock.patch.object(launcher,'ROOT',self.root), mock.patch.object(launcher,'port_busy',return_value=False), mock.patch.object(launcher.subprocess,'Popen',side_effect=AssertionError('child launched')), mock.patch.object(launcher,'log') as output:
            before=Path.cwd()
            try:self.assertEqual(launcher.main(),1)
            finally:os.chdir(before)
            self.assertIn(reason,' '.join(str(a) for call in output.call_args_list for a in call.args))
    def test_missing_refuses_before_child(self):
        self.node.unlink(); self.refuse_main('runtime missing')
    def test_hash_refuses_before_child(self):
        self.node.write_bytes(b'changed'); self.refuse_main('runtime hash mismatch')
    def test_architecture_refuses_before_child(self):
        self.manifest['architecture']='x64'; self.write_manifest(); self.refuse_main('runtime platform/architecture mismatch')
    def test_duplicate_launcher_lock(self):
        runtime=self.root/'.zeroos-runtime';runtime.mkdir(mode=0o700)
        with (runtime/'launcher.lock').open('a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            with mock.patch.object(launcher,'ROOT',self.root),mock.patch.object(launcher,'log') as output,mock.patch.object(launcher.subprocess,'Popen',side_effect=AssertionError('child launched')):
                before=Path.cwd()
                try:self.assertEqual(launcher.main(),1)
                finally:os.chdir(before)
                self.assertIn('already owns',' '.join(str(a) for c in output.call_args_list for a in c.args))
if __name__=='__main__':unittest.main()
