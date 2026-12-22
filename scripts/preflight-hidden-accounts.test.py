"""69169 purge pre-flight, synthetic data only (fake HOME in a temp dir). Asserts read-only behaviour and that no
names, keys, key ids, invite ids or paths are printed."""
import hashlib,json,os,shutil,subprocess,sys,tempfile,time,unittest
HERE=os.path.dirname(os.path.abspath(__file__));SCRIPT=os.path.join(HERE,'preflight-hidden-accounts.py')
SECRETS=['Synthetic Secret Name','tskey-auth-synthetic-never-live','synthetic-key-id-123','inv-synthetic-secret','owner-secret-name']
def tree_digest(root):
    out=[]
    for d,dirs,files in os.walk(root):
        dirs.sort()
        for f in sorted(files):
            p=os.path.join(d,f);st=os.lstat(p)
            with open(p,'rb') as h: out.append((os.path.relpath(p,root),hashlib.sha256(h.read()).hexdigest(),st.st_mtime_ns))
        out.append((os.path.relpath(d,root),'dir',os.lstat(d).st_mtime_ns))
    return out
class PreflightTest(unittest.TestCase):
    def build(self,recovery=False):
        top=tempfile.mkdtemp(prefix='preflight-synthetic-');self.addCleanup(shutil.rmtree,top);home=os.path.join(top,'home');root=os.path.join(top,'data')
        os.makedirs(os.path.join(home,'zeroos-qualification','.zeroos'));os.makedirs(os.path.join(root,'identity'));os.makedirs(os.path.join(root,'personal','p1','conversations'))
        with open(os.path.join(home,'zeroos-qualification','.zeroos','config.json'),'w') as f: json.dump({'dataRoot':root},f)
        now=int(time.time()*1000);old=now-3_600_000
        def person(i,lifecycle='pending-confirmation',reason=None,creds=(),invites=()):
            return {'id':'person_%032x'%i,'displayName':'Synthetic Secret Name','template':'User','lifecycle':lifecycle,'reason':reason,'hold':None,'partitionId':'p%d'%i,'revision':1,
                    'remote':{'blocked':False,'credentials':list(creds),'invitations':list(invites),'revision':1}}
        store={'schemaVersion':7,'revision':3,'authRun':{'state':'clean','generation':2},'recovery':{'reason':'r'} if recovery else None,
               'accounts':[{'id':'studio','displayName':'owner-secret-name','template':'Mac admin','lifecycle':'active','reason':None,'hold':None},
                           person(1),person(2,'retired','invite-cancelled-v1',invites=[{'id':'inv-synthetic-secret','state':'revoked','expiresAt':old}]),
                           person(3,'active',creds=[{'state':'active','stableId':'n1'}]),
                           person(4,invites=[{'id':'inv-synthetic-secret','state':'prepared','expiresAt':now+600_000}]),
                           person(5,'retired','mac-admin-delete-v1:complete'),person(6,'retired','mac-admin-delete-v1:pending')],
               'activity':[{'actor':'studio','target':'person_%032x'%1}],
               'mobileInvitations':[{'operationId':'0123456789abcdef','actor':{'kind':'host'},'stage':'not-created','reason':'provider-uncertain','cleanup':'revoked','keyId':'synthetic-key-id-123','keyUntil':now+86_400_000,'admittedAt':old,'targetId':None,'request':{'displayName':'Synthetic Secret Name','key':'tskey-auth-synthetic-never-live'}}],
               'mobileApprovals':[]}
        with open(os.path.join(root,'identity','store.json'),'w') as f: json.dump(store,f)
        with open(os.path.join(root,'content-layout.json'),'w') as f: json.dump({'version':2,'revision':1,'partitions':[{'principal':'person_%032x'%1,'partitionId':'p1','relativePath':'personal/p1'}]},f)
        with open(os.path.join(root,'personal','p1','conversations','user.json'),'w') as f: f.write('{"conversations":[]}')
        return home,root
    def run_script(self,home):
        env={**os.environ,'HOME':home}
        return subprocess.run([sys.executable,SCRIPT],env=env,capture_output=True,text=True,check=True).stdout
    def test_read_only_and_redacted(self):
        home,root=self.build();before=tree_digest(root)
        out=self.run_script(home)
        self.assertEqual(tree_digest(root),before,'nothing on the synthetic root changed')
        for secret in SECRETS+[root,home]: self.assertNotIn(secret,out)
        self.assertIn('accounts 7',out)
        est=[l.rsplit('estimate=',1)[1] for l in out.splitlines() if 'estimate=' in l and l.startswith('person_')]
        self.assertEqual(est,['keep','cancelled','keep','keep','deleted','keep'])
        self.assertIn('settled=True',out);self.assertIn("estimate-summary {'keep': 4, 'cancelled': 1, 'deleted': 1} blocked-by-review=False",out)
        for l in out.splitlines():
            if l.startswith('person_'): self.assertLessEqual(len(l.split()[0]),15,'only short id prefixes')
    def test_recovery_blocks_every_estimate(self):
        home,root=self.build(recovery=True);out=self.run_script(home)
        self.assertIn("estimate-summary {'keep': 6} blocked-by-review=True",out)
    def test_pending_account_stays_regardless_of_onboarding_time(self):
        import importlib.util
        spec=importlib.util.spec_from_file_location('preflight',SCRIPT);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
        now=int(time.time()*1000);pid='person_%032x'%9
        a={'id':pid,'lifecycle':'pending-confirmation','reason':None,'hold':None,'remote':{'blocked':False,'credentials':[],'invitations':[]}}
        iso=lambda ms:time.strftime('%Y-%m-%dT%H:%M:%S',time.gmtime(ms/1000))+'.000Z'
        s=lambda at:{'accounts':[{'id':'studio'},a],'activity':[{'actor':'studio','target':pid,'at':iso(at)}],'mobileInvitations':[],'mobileApprovals':[]}
        self.assertEqual(m.estimate(s(now-60_000),a,now),'keep','added a minute ago')
        self.assertEqual(m.estimate(s(now-30*86_400_000),a,now),'keep','added thirty days ago')
        self.assertEqual(m.estimate({**s(now),'activity':[]},a,now),'keep','no onboarding history')
    def test_known_key_requires_recorded_revocation(self):
        import importlib.util
        spec=importlib.util.spec_from_file_location('preflight',SCRIPT);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
        now=1_700_000_000_000
        person={'id':'person_%032x'%7,'lifecycle':'retired','reason':'invite-cancelled-v1','hold':None,'remote':{}}
        receipt={'actor':{'kind':'host'},'targetId':person['id'],'stage':'prepared','cleanup':'none','keyId':'synthetic-key','admittedAt':now-360_000,'keyUntil':now-1}
        s={'accounts':[{'id':'studio'},person],'mobileInvitations':[receipt]}
        self.assertEqual(m.estimate(s,person,now),'keep')
        receipt['cleanup']='revoked'
        self.assertEqual(m.estimate(s,person,now),'cancelled')
if __name__=='__main__': unittest.main()
