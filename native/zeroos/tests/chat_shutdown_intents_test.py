"""Private intent protocol, injected HTTP only; no ports, signals or services."""
import io, json, sys, unittest, threading
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
from controller_intents import ControllerIntents

class IntentTests(unittest.TestCase):
    def fixture(self, requests=None):
        calls=[]; output=io.StringIO()
        def request(path, method='GET', **kw):
            calls.append((path, method, kw))
            if path == '/ai-runtime/requests': return {'ok':True,'sessionId':'session','requests':requests or []}
            return {'lifecycle':'stopping', 'chatShutdown':kw.get('body',{}).get('chatShutdown')}
        return ControllerIntents(request, lambda:True, io.StringIO(), output, start_reader=False), calls, output
    def test_observation_returns_only_identity_never_content(self):
        intent,calls,out=self.fixture([{'origin':{'id':'request','mode':'chat','capability':'auto','conversationId':'private'},'status':'running','preview':{'text':'PRIVATE'}}])
        intent.handle({'action':'observe','nonce':'a'})
        self.assertEqual(json.loads(out.getvalue()), {'nonce':'a','ok':True,'target':{'requestId':'request','sessionId':'session'}})
        self.assertEqual(calls[0][0],'/ai-runtime/requests')
        self.assertNotIn('PRIVATE',out.getvalue())
    def test_exact_confirmed_identity_goes_to_existing_lifecycle_path(self):
        intent,calls,out=self.fixture()
        target={'requestId':'request','sessionId':'session'}
        self.assertTrue(intent.handle({'action':'shutdown','nonce':'b','target':target}))
        self.assertEqual(calls[-1][0:2],('/lifecycle/stop','POST'))
        self.assertEqual(calls[-1][2]['body'],{'chatShutdown':target})
        self.assertIsNotNone(intent.deadline)
        self.assertTrue(intent.stop_requested)
    def test_consequential_work_is_not_selected(self):
        for origin in [{'id':'coding','mode':'chat','capability':'coding'}, {'id':'image','mode':'image','capability':'image'}]:
            intent,calls,out=self.fixture([{'origin':origin,'status':'running'}]); intent.handle({'action':'observe','nonce':'c'})
            self.assertIsNone(json.loads(out.getvalue())['target'])
            self.assertFalse(any(method=='POST' for _,method,_ in calls))
    def test_decline_eof_and_malformed_commands_are_inert(self):
        intent,calls,out=self.fixture()
        intent.read()
        self.assertFalse(intent.handle({'action':'adopt','nonce':'d'}))
        self.assertFalse(intent.handle({'action':'shutdown','nonce':'e','target':{'requestId':'foreign'}}))
        self.assertEqual(calls,[])
    def test_private_reader_accepts_explicit_shutdown_before_main_readiness(self):
        stopped=threading.Event(); output=io.StringIO(); calls=[]
        def request(*args,**kw): calls.append((args,kw)); return {'lifecycle':'stopping'}
        stream=io.StringIO(json.dumps({'action':'shutdown','nonce':'startup','target':None})+'\n')
        ControllerIntents(request,lambda:True,stream,output,shutdown_requested=stopped.set)
        self.assertTrue(stopped.wait(1), 'startup must not defer private shutdown until readiness')
        self.assertEqual(calls[0][0],('/lifecycle/stop','POST'))
        self.assertTrue(json.loads(output.getvalue())['ok'])
    def test_generic_stop_receipt_cannot_confirm_targeted_cancellation(self):
        for receipt in [{'lifecycle':'stopping'},{'lifecycle':'off','chatShutdown':None},{'lifecycle':'off','chatShutdown':{'requestId':'other','sessionId':'session'}}]:
            out=io.StringIO()
            intent=ControllerIntents(lambda *a,**kw:receipt,lambda:True,io.StringIO(),out,start_reader=False)
            self.assertFalse(intent.handle({'action':'shutdown','nonce':'receipt','target':{'requestId':'request','sessionId':'session'}}))
            self.assertFalse(intent.stop_requested);self.assertIsNone(intent.deadline)
    def test_refusal_never_exits_or_claims_settlement(self):
        out=io.StringIO()
        intent=ControllerIntents(lambda *a,**kw:{'ok':False},lambda:True,io.StringIO(),out,start_reader=False)
        self.assertFalse(intent.handle({'action':'shutdown','nonce':'f','target':None}))
        self.assertFalse(json.loads(out.getvalue())['ok'])
        self.assertIsNone(intent.deadline)
    def test_unavailable_api_uses_ordinary_cleanup_without_cancellation(self):
        out=io.StringIO(); calls=[]
        intent=ControllerIntents(lambda *a,**kw:calls.append(a),lambda:False,io.StringIO(),out,start_reader=False)
        intent.handle({'action':'observe','nonce':'unknown'})
        self.assertIsNone(json.loads(out.getvalue())['target'])
        self.assertTrue(intent.handle({'action':'shutdown','nonce':'ordinary','target':None}))
        self.assertEqual(calls,[])
        self.assertIsNotNone(intent.deadline)
    def test_generic_signals_do_not_acquire_chat_cancellation_intent(self):
        import launcher, signal
        from unittest import mock
        for sig in [signal.SIGINT, signal.SIGTERM, signal.SIGHUP]:
            launcher.requested_exit=False
            with mock.patch.object(launcher,'request',side_effect=AssertionError('signal must not request cancel')):
                launcher.on_signal(sig,None)
            self.assertTrue(launcher.requested_exit)
        launcher.requested_exit=False
    def test_existing_session_header_carries_confirmed_json_body(self):
        import launcher
        from unittest import mock
        response=mock.MagicMock();response.__enter__.return_value.read.return_value=b'{"lifecycle":"stopping"}'
        with mock.patch.object(launcher.urllib.request,'urlopen',return_value=response) as opener:
            launcher.request('/lifecycle/stop','POST',body={'chatShutdown':None},limit=65536)
        request=opener.call_args.args[0]
        self.assertEqual(request.get_header('X-zeroos-session'),launcher.SESSION)
        self.assertEqual(request.get_header('Content-type'),'application/json')
        self.assertEqual(json.loads(request.data),{'chatShutdown':None})
    def test_confirmed_stop_is_not_duplicated_or_retried_from_recovery(self):
        import launcher
        from unittest import mock
        calls=[]
        def request(path,method='GET',**kw): calls.append((path,method)); return {'lifecycle':'recovery'}
        with mock.patch.object(launcher,'owned_api',return_value=True),mock.patch.object(launcher,'request',side_effect=request),mock.patch.object(launcher.time,'monotonic',side_effect=[0,90]),mock.patch.object(launcher.time,'sleep'),mock.patch.object(launcher,'log'):
            self.assertFalse(launcher.graceful_stop(deadline=90,stop_already_requested=True))
        self.assertEqual(calls,[('/lifecycle/status','GET')])
if __name__ == '__main__': unittest.main()
