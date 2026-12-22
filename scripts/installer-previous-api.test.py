"""Run the real prior API entry and Identity against a private test projection."""
import json
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
from installer_fixture_scope import projection_test_root
import installer_previous_api as previous
from installer_startup import StartupFailure
from owned_runtime import resolve_owned_node
from validation_network import loopback_job_arguments


class PriorReaderTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix='zeroos-launcher-projection-',dir='/private/tmp')
        self.addCleanup(directory.cleanup)
        self.root = projection_test_root(Path(directory.name))
        self.runtime = self.root/'previous-release'
        shutil.copytree(PROJECTION,self.runtime,symlinks=True)
        self.home,self.data,self.config = self.root/'home', self.root/'data', self.root/'home/.zeroos'
        for entry in (self.home,self.data,self.config):
            entry.mkdir(mode=0o700)
        (self.config/'config.json').write_text(json.dumps({'dataRoot':str(self.data),'layoutVersion':1}))
        (self.data/'preserved').write_text('restored bytes')
        self.entry = self.runtime/'scripts/startup-entry.mjs'
        self.entry.rename(self.entry.with_name('original-entry.mjs'))
        self.entry.write_text("await import('./original-entry.mjs');\n")
        self.node = self.runtime/'runtime/node/bin/node'
        self.node.parent.mkdir(mode=0o700,parents=True)
        subprocess.run(['/bin/cp','-c',str(NODE),str(self.node)],check=True,
                       stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        shutil.copyfile(NODE.parents[3]/'runtime-manifest.json',self.runtime/'runtime-manifest.json')
        self.assertEqual(resolve_owned_node(self.runtime),str(self.node))
        # Replace just the OS-account selector in this throwaway projection.
        # The prior entry, real Identity reader/composition, and both HTTP
        # endpoints are exercised from their own release files.
        selection = {'scope':'production','root':str(self.data),'home':str(self.home),
                     'configurationDirectory':str(self.config)}
        source = self.runtime/'server/identitySelection.ts'
        before, marker = source.read_text(), " binding=null; // RB3 phone B1"
        self.assertEqual(before.count(marker),1)
        source.write_text(before.replace(marker,
            " binding=new RequiredRootBinding(Object.freeze("+json.dumps(selection)+" as RequiredSelection));\n"
            " return binding;\n"+marker))
        loader = self.runtime/'node_modules/tsx/dist/loader.mjs'
        init = ("const {initializeIdentityStore}=await import('./server/identity.ts');"
                "await initializeIdentityStore("+json.dumps(str(self.data/'identity'))+");")
        setup = [str(self.node),'--import',str(loader),'--input-type=module','-e',init]
        subprocess.run(loopback_job_arguments(setup),cwd=self.runtime,
                       env={'PATH':'/usr/bin:/bin','HOME':str(self.home),'TMPDIR':str(self.root)},
                       check=True,timeout=20,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)

    def probe(self, timeout=12):
        return previous.check_previous_api(self.runtime,self.data,self.config,self.home,timeout=timeout)

    def test_real_reader_boots_and_cannot_write_or_contact_another_listener(self):
        with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as neighbor:
            neighbor.bind(('127.0.0.1',0))
            neighbor.listen()
            port = neighbor.getsockname()[1]
            self.entry.write_text(
                "import fs from 'node:fs';\n"
                "import net from 'node:net';\n"
                "import {spawnSync} from 'node:child_process';\n"
                "let refused=false;\n"
                "try { fs.writeFileSync("+json.dumps(str(self.data/'preserved'))+",'changed'); }"
                " catch(e) { if(e.code==='EPERM'||e.code==='EACCES') refused=true; }\n"
                "if (!refused || spawnSync('/usr/bin/true').error?.code!=='EPERM') throw Error('Sandbox read-only proof failed');\n"
                "await new Promise((resolve,reject)=>{const socket=net.connect("+str(port)+",'127.0.0.1');"
                "socket.once('connect',()=>{socket.destroy();reject(Error('Outbound connection allowed'));});"
                "socket.once('error',e=>['EPERM','EACCES'].includes(e.code)?resolve():reject(e));});\n"
                "await import('./original-entry.mjs');\n")
            self.probe()
            neighbor.setblocking(False)
            with self.assertRaises(BlockingIOError):
                neighbor.accept()
        self.assertEqual((self.data/'preserved').read_text(),'restored bytes')

    def test_http_healthy_without_usable_identity_does_not_qualify(self):
        (self.data/'.zeroos-layout-incomplete.json').write_text('{}\n')
        requests, original = [], previous._request
        def observe(*args,**kwargs):
            response = original(*args,**kwargs)
            if response and args[2] in ('GET','POST'):
                requests.append((args[2],response))
            return response
        with patch.object(previous,'_request',observe),self.assertRaisesRegex(StartupFailure,'startup-timeout'):
            self.probe(timeout=5)
        self.assertTrue(any(m=='GET' and code==200 and body.get('ok') is True for m,(code,body) in requests))
        self.assertTrue(any(m=='POST' and code==200 and body.get('status')=='unavailable' for m,(code,body) in requests))

    def test_previous_timeout_retires_owned_child(self):
        self.entry.write_text("await new Promise(()=>{});\n")
        observed = []
        spawn = previous.spawn_owned_service
        def track(*args,**kwargs):
            child = spawn(*args,**kwargs)
            observed.append(child.pid)
            return child
        with patch.object(previous,'spawn_owned_service',track),self.assertRaisesRegex(StartupFailure,'startup-timeout'):
            self.probe(timeout=.25)
        self.assertEqual(len(observed),1)
        self.assertTrue(previous.group_gone(observed[0]))


if __name__=='__main__':
    PROJECTION,NODE = map(Path,sys.argv[1:])
    projection_test_root(PROJECTION.parent)
    if PROJECTION != PROJECTION.parent/'api-source' or PROJECTION.resolve(strict=True)!=PROJECTION:
        raise SystemExit('A private staged API projection is required.')
    if NODE.resolve(strict=True)!=NODE or resolve_owned_node(NODE.parents[3])!=str(NODE):
        raise SystemExit('A verified release-owned Node is required.')
    unittest.main(argv=[sys.argv[0],'-v'])
