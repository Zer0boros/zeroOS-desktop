"""Pure pipe fixtures only: no launcher main, service, real root or native GUI."""
import importlib.util
import io
import json
import os
import pathlib
import unittest
import subprocess

class HostEntryTests(unittest.TestCase):
    def module(self):
        path=pathlib.Path(__file__).with_name('host_entry.py')
        self.assertTrue(path.is_file(), 'Run17 API-only host lane is missing')
        spec=importlib.util.spec_from_file_location('host_entry',path)
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        return module
    def test_handshake_and_private_fd(self):
        module=self.module();r,w=os.pipe();key='A'*43
        os.write(w,(json.dumps({'v':1,'key':key})+'\n').encode())
        with os.fdopen(r) as incoming:
            lane=module.HostLane.from_controller(incoming)
        os.close(w)
        self.assertFalse(os.get_inheritable(lane.read_fd));self.assertFalse(os.get_inheritable(lane.write_fd))
        self.assertEqual(json.loads(os.read(lane.read_fd,128)),{'v':1,'key':key})
        self.assertEqual(set(lane.environment({})),{'ZEROOS_HOST_LANE_FD'})
        lane.close_writer();self.assertEqual(os.read(lane.read_fd,1),b'');lane.close()
    def test_deferred_media_frame_accepts_key_first_native_input(self):
        module=self.module()
        r,w=os.pipe()
        key='A'*43
        os.write(w,json.dumps({'key':key,'v':1}).encode()+b'\n')
        os.close(w)
        with os.fdopen(r) as incoming:
            lane=module.HostLane.from_controller(incoming,defer=True)
        self.addCleanup(lane.close)
        lane.media_workspace=['2','30','2','45']
        lane.environment({})
        self.assertEqual(os.read(lane.read_fd,256), ('{"v":2,"key":"'+key+'","mediaWorkspace":["2","30","2","45"]}\n').encode())

    def test_normal_child_cannot_inherit_host_pipe(self):
        module=self.module();lane=module.HostLane(b'{}\n')
        try:
            code="import os,sys;fd=int(sys.argv[1]);\ntry: os.fstat(fd)\nexcept OSError: sys.exit(0)\nsys.exit(1)"
            subprocess.run(['/usr/bin/python3','-B','-c',code,str(lane.read_fd)],check=True,close_fds=True)
        finally:lane.close()
    def test_duplicate_or_malformed_handshake_refuses(self):
        module=self.module()
        for value in [b'{}\n',b'{"v":1,"key":"short"}\n',b'{"v":1,"v":1,"key":"'+b'A'*43+b'"}\n',b'x'*129]:
            r,w=os.pipe();os.write(w,value);os.close(w)
            with os.fdopen(r) as incoming:
                with self.assertRaises(ValueError):module.HostLane.from_controller(incoming)
    def test_legacy_observe_finds_active_research_without_stopping_it(self):
        from controller_intents import ControllerIntents
        for status in ('admitting', 'running', 'completed', 'cancelled'):
            with self.subTest(status=status):
                out = io.StringIO()
                def observe(path, method='GET', **kwargs):
                    self.assertEqual((path, method), ('/ai-runtime/requests', 'GET'))
                    return {'ok': True, 'sessionId': 's1', 'requests': [
                        {'status': 'running', 'origin': {'id': 'build', 'mode': 'chat', 'capability': 'coding'}},
                        {'status': 'running', 'origin': {'id': 'art', 'mode': 'image', 'capability': 'image'}},
                        {'status': status, 'origin': {'id': 'r1', 'mode': 'chat', 'capability': 'research'}},
                    ]}
                intent = ControllerIntents(observe, lambda: True, io.StringIO(), out, start_reader=False)
                self.assertFalse(intent.handle({'action': 'observe', 'nonce': 'n1'}))
                target = {'requestId': 'r1', 'sessionId': 's1'} if status in ('admitting', 'running') else None
                self.assertEqual(json.loads(out.getvalue()), {'nonce': 'n1', 'ok': True, 'target': target})
                self.assertFalse(intent.stop_requested)

    def test_intent_eof_callback_never_requests_stop(self):
        from controller_intents import ControllerIntents
        ended=[];stops=[]
        # New additive notification must preserve EOF's existing no-service-stop rule.
        owner=ControllerIntents(lambda *a,**k:stops.append(a),lambda:True,io.StringIO(''),io.StringIO(),start_reader=False,on_disconnect=lambda:ended.append(True))
        owner.read();self.assertEqual(ended,[True]);self.assertEqual(stops,[])
if __name__=='__main__':unittest.main()
