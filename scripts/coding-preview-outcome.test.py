"""Private protocol checks for the plain Coding first-use preview."""
import hashlib,json,os,subprocess,sys,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
import identity_setup as setup
from offline_recovery import encoded

class Channel:
    def __init__(self, clock, *, late=False, wrong=False, lost=False):
        self.clock=clock;self.late=late;self.wrong=wrong;self.lost=lost;self.frames=[]
    def send(self, frame):self.frames.append(frame)
    def receive(self, deadline):
        offer=self.frames[-1]
        self.clock[0]=deadline if self.late else self.clock[0]+1
        return {'action':'apply','digest':'wrong' if self.wrong else offer['digest'],'nonce':offer['binding']['nonce']}
    def live(self,deadline):
        if self.lost:raise ValueError('arbitrary private control message')

class OutcomeTests(unittest.TestCase):
    def test_only_exact_accepted_apply_reports_definite_pre_effect_refusal(self):
        for options,reason in [({'late':True},'approval-expired'),({'lost':True},'controller-unavailable')]:
            clock=[10.0];channel=Channel(clock,**options)
            setup.confirm(channel,lambda:{},lambda _:self.fail('effect reached'),coding=True,
                          clock=lambda:clock[0],wall=lambda:clock[0])
            offer,receipt=channel.frames
            self.assertEqual(receipt,{'kind':'coding-first-use-refused','state':'not-started','operationId':offer['binding']['operationId'],
                'approvalDigest':offer['digest'],'reason':reason,'recheckMs':0,'effectMs':0})
        clock=[10.0];channel=Channel(clock,wrong=True)
        with self.assertRaises(ValueError):
            setup.confirm(channel,lambda:{},lambda _:self.fail('effect reached'),coding=True,clock=lambda:clock[0],wall=lambda:clock[0])
        self.assertEqual(len(channel.frames),1)

    def test_unknown_effect_error_cannot_claim_no_write(self):
        clock=[10.0];channel=Channel(clock)
        def effect(_):raise OSError('unknown after write')
        with self.assertRaises(OSError):
            setup.confirm(channel,lambda:{},effect,coding=True,clock=lambda:clock[0],wall=lambda:clock[0])
        self.assertEqual(len(channel.frames),1)

    def test_private_child_receipt_requires_exact_exit_peer_and_request(self):
        binding={'operationId':'36c29271-2bc1-4252-9272-2fdbb97520dc','nonce':'synthetic'}
        digest=hashlib.sha256(encoded(binding)).hexdigest()
        frame={'kind':'coding-first-use-pre-effect','operationId':binding['operationId'],'approvalDigest':digest,'reason':'reader-unverified'}
        self.assertEqual(setup.coding_child_refusal(78,encoded(frame),binding),'reader-unverified')
        for code,change in [(1,{}),(-9,{}),(78,{'reason':'oops'}),(78,{'operationId':'wrong'}),(78,{'approvalDigest':'0'*64}),(78,{'path':'private'})]:
            self.assertIsNone(setup.coding_child_refusal(code,encoded({**frame,**change}),binding))
        for bad in [b'{}',b'not-json',b'[]',b'x'*2000,encoded(frame)[:-1]+b',"reason":"reader-unverified"}']:
            self.assertIsNone(setup.coding_child_refusal(78,bad,binding))

    def test_recheck_fault_categories_and_expiry_during_control_check(self):
        clock=[10.0];channel=Channel(clock)
        def expired(deadline):
            clock[0]=deadline
            raise ValueError('private pipe description')
        channel.live=expired
        setup.confirm(channel,lambda:{},lambda _:self.fail('effect reached'),coding=True,clock=lambda:clock[0],wall=lambda:clock[0])
        self.assertEqual(channel.frames[-1]['reason'],'approval-expired')
        from preview_identity import CODING
        selected={'scope':'preview','namespace':CODING.namespace}
        binding={'monotonicDeadline':100,'expiresAt':100000,'target':{'action':'initialize-local-identity','checkpoint':'fixture',
            'verifiedCheckpoint':{'readerInventorySha256':'0'*64}}}
        with patch.object(setup.time,'monotonic',return_value=0),patch.object(setup.time,'time',return_value=0),patch.object(setup.selection,'select',return_value=selected):
            for stage,expected in [('setup_reader','reader-unverified'),('observation','target-unverified')]:
                with patch.object(setup,'setup_reader',return_value={}),patch.object(setup,stage,side_effect=ValueError('private detail')):
                    with self.assertRaises(setup.CodingFirstUseRefusal) as failure:
                        setup.verify_bound_frontier(binding,Path('/fixture'),coding=True)
                    self.assertEqual(str(failure.exception),expected)

    @unittest.skipUnless(os.environ.get('ZEROOS_TEST_OWNED_NODE'),'requires the enclosing test Node')
    def test_actual_private_node_frame_rejects_duplicates_mismatch_and_post_write_failure(self):
        with tempfile.TemporaryDirectory() as temporary:
            base=Path(temporary).resolve()
            scripts=base/'scripts';server=base/'server';root=base/'empty';config=base/'config.json'
            for p in (scripts,server,root):p.mkdir(mode=0o700)
            config.write_bytes(b'{}');(base/'package.json').write_text('{"type":"module"}')
            effect=scripts/'identity-setup-effect.mjs';effect.write_bytes(Path(__file__).with_name(effect.name).read_bytes())
            selected={'scope':'preview','home':str(base),'root':str(root)}
            (server/'qualificationStartup.ts').write_text('export const requiredIdentity={selection:'+json.dumps(selected)+'};')
            (server/'offlineRootTransition.ts').write_text('export function runRetiredRootChange(){throw Error()}')
            (server/'nativeEffects.ts').write_text('export const nativeEffects={};')
            (server/'personalPreview.ts').write_text("""import fs from 'node:fs';
export async function initializeSelectedIdentity(binding,frontier){frontier();fs.mkdirSync(binding.selection.root+'/identity');throw Error('synthetic post-mkdir failure')}""")
            python=base/'runtime/python/bin/zeroos-python'
            python.parent.mkdir(parents=True);python.symlink_to(sys.executable)
            (scripts/'identity_setup.py').write_text("""import hashlib,json,sys
from pathlib import Path
assert sys.argv[1:]==['--verify-coding-first-use-frontier']
raw=sys.stdin.buffer.read();binding=json.loads(raw);mode=Path(__file__).with_name('case').read_text()
if mode=='post-write':sys.exit(0)
row={'kind':'coding-first-use-pre-effect','operationId':binding['operationId'],'reason':'reader-unverified','approvalDigest':hashlib.sha256(raw).hexdigest()}
if mode=='wrong-id':row['operationId']='different'
if mode=='wrong-digest':row['approvalDigest']='f'*64
out=json.dumps(row,sort_keys=True,separators=(',',':'))
if mode=='duplicate':out=out[:-1]+',"reason":"reader-unverified"}'
if mode=='duplicate-id':out=out[:-1]+',"operationId":"'+binding['operationId']+'"}'
sys.stdout.write(out);sys.exit(78)""")
            def ident(file):
                row=file.stat();return [row.st_dev,row.st_ino]
            binding={'operationId':'362a6ee9-34f9-474c-ab30-bcb03a964abf','expiresAt':9_000_000_000_000,
                'target':{'uid':os.getuid(),'action':'initialize-local-identity','home':str(base),'identityTarget':str(root/'identity'),
                'root':ident(root),'config':{'path':str(config),'identity':ident(config),'sha256':hashlib.sha256(config.read_bytes()).hexdigest()},
                'setupLifecycle':{'kind':'coding-preview-first-use'}}}
            r,w=os.pipe();os.set_blocking(r,False)
            try:
                for mode in ['valid','duplicate','duplicate-id','wrong-id','wrong-digest','post-write']:
                    (scripts/'case').write_text(mode)
                    proc=subprocess.run([os.environ['ZEROOS_TEST_OWNED_NODE'],effect,str(r)],input=encoded(binding),
                        capture_output=True,pass_fds=(r,),cwd=base,timeout=20,env={'HOME':str(base),'TMPDIR':str(base),'PATH':'/usr/bin:/bin'})
                    if mode=='valid':
                        self.assertEqual(setup.coding_child_refusal(proc.returncode,proc.stdout,binding),'reader-unverified')
                    else:
                        self.assertNotEqual(proc.returncode,0)
                        self.assertIsNone(setup.coding_child_refusal(proc.returncode,proc.stdout,binding))
                    self.assertEqual((root/'identity').exists(),mode=='post-write')
            finally:os.close(r);os.close(w)

if __name__=='__main__':unittest.main()
