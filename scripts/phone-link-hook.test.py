"""Synthetic private-route lifecycle: all system calls recorded by Fake, no real CLI or DNS.

206 route 2 (S8-d): the name service is the launcher's own child (scripts/zeroos_dns.py), started by a stubbed
phone_link.start_dns; no plist is needed. A hand-made legacy LaunchAgent is booted out only from its exact path."""
import hashlib, inspect, json, os, shutil, sys, tempfile, types
from pathlib import Path
def no_process(event, args):
    if event in ('subprocess.Popen','os.system','os.posix_spawn','os.spawn'):
        raise AssertionError('System command forbidden in phone fixture: '+repr((event,args)))
sys.addaudithook(no_process)
sys.path.insert(0, sys.argv[1] if len(sys.argv)>1 else str(Path(__file__).resolve().parent))
import phone_link
root=Path(tempfile.mkdtemp(prefix='phone-link-',dir='/private/tmp'))
checks=0

def installation(label, ip, port):
    home=root/label; base=home/'zeroos-fixture'; config=base/'.zeroos';config.mkdir(parents=True)
    # 206: no plist file exists; only its exact legacy path is known.
    plist=home/'Library/LaunchAgents'/'local.zeroos.private-dns.plist'
    binding={'version':1,'nodeId':'node_'+label,'tailnetDnsName':label+'.ts.net','ipv4':ip}
    profile={'version':2,'origin':'https://zeroos.home.arpa','rpId':'zeroos.home.arpa','bindAddress':'127.0.0.1','listenPort':port,'serviceMode':'personal-text-projects','certificate':{'provider':'caddy-internal'},'storeId':'00000000-0000-4000-8000-000000000000','routeBinding':binding}
    file=config/'config.json';raw=json.dumps({'dataRoot':str(base/'data'),'layoutVersion':2,'privateConnection':profile});file.write_text(raw);file.chmod(0o600)
    sel={'mode':'production-required','scope':'production','home':str(home),'workspaceParent':str(base),'configurationDirectory':str(config),'configSha256':hashlib.sha256(raw.encode()).hexdigest(),'configIdentity':[file.stat().st_dev,file.stat().st_ino],'personalAccess':{'address':'127.0.0.1'}}
    return sel,binding,plist,f'127.0.0.1:{port}'

class Child:
    """Stands in for the zeroos_dns.py child process."""
    stdout=None
    def __init__(self,stubborn=False):self.alive=True;self.stubborn=stubborn;self.signals=[]
    def poll(self):return None if self.alive else 0
    def terminate(self):
        self.signals.append('TERM')
        if not self.stubborn:self.alive=False
    def kill(self):
        self.signals.append('KILL')
        if not self.stubborn:self.alive=False
    def wait(self,timeout=None):
        if self.alive:raise phone_link.subprocess.TimeoutExpired('zeroos_dns',timeout)
        return 0

class Fake:
    def __init__(self, install, loaded=False, entry=None):
        self.sel,self.binding,self.plist,self.target=install;self.loaded=loaded;self.entry=entry;self.calls=[];self.fail_serve=False;self.fail_stop=False;self.unknown=False;self.job_path=str(self.plist)
        self.children=[];self.dns_line='ready';self.spawn_error=False;self.stubborn=False;self.dns_exits=False
        self.status={'BackendState':'Running','Self':{'ID':self.binding['nodeId'],'TailscaleIPs':[self.binding['ipv4']]},'CurrentTailnet':{'MagicDNSSuffix':self.binding['tailnetDnsName']}}
    def spawn(self,route):
        self.calls.append(['spawn',route['binding']['ipv4']])
        if self.spawn_error:raise OSError('synthetic spawn failure')
        # A child that holds port 53 makes ours report port-busy (the real bind fails).
        line='port-busy' if self.loaded else self.dns_line
        child=Child(self.stubborn);self.children.append(child)
        if line=='port-busy' or self.dns_exits:child.alive=False
        if line=='port-busy':phone_link.status_path().write_text('{"state":"port-busy"}')
        elif getattr(self,'child_writes',False):phone_link.status_path().write_text('{"state":"answering"}')
        return child,line
    @property
    def running(self):return [c for c in self.children if c.alive]
    def __call__(self,args,**kw):
        self.calls.append(args);out='';rc=0
        if args[:2]==['/bin/launchctl','print']:rc=0 if self.loaded else 113;out='\tpath = '+self.job_path+'\n'
        elif args[:2]==['/bin/launchctl','bootstrap']:self.loaded=True
        elif args[:2]==['/bin/launchctl','bootout']:
            if self.fail_stop:rc=1
            else:self.loaded=False
        elif args[1:]==['status','--json']:out=json.dumps(self.status)
        elif args[1:]==['serve','status','--json']:out='[]' if self.unknown else json.dumps({'TCP':{'443':self.entry}} if self.entry is not None else {})
        elif args[1:3]==['serve','--bg']:
            assert args==[phone_link.TAILSCALE,'serve','--bg','--tcp','443','tcp://'+self.target]
            if self.fail_serve:rc=1
            else:self.entry={'TCPForward':self.target}
        elif args[1:]==['serve','--tcp','443','off']:
            if self.fail_stop:rc=1
            else:self.entry=None
        else:raise AssertionError('Unexpected system command '+repr(args))
        assert kw['env'].get('TAILSCALE_BE_CLI')=='1'
        return types.SimpleNamespace(returncode=rc,stdout=out.encode())

log=lambda *a,**k:None
old_access=phone_link.os.access;phone_link.os.access=lambda p,m:p==phone_link.TAILSCALE
phone_link.RUNTIME=root/'release-runtime';phone_link.RUNTIME.mkdir()
real_start_dns=getattr(phone_link,'start_dns',None)

def up(f,logger=log):
    phone_link.start_dns=f.spawn
    return phone_link.up(logger,f,selection=f.sel)

def check(ok, message):
    global checks
    assert ok,message;checks+=1;print('PASS',message)

try:
    a=installation('alpha','100.64.10.1',8443);b=installation('beta','100.70.20.2',9443)
    for inst in (a,b):
        f=Fake(inst);receipt=up(f)
        check(len(f.running)==1 and f.entry=={'TCPForward':f.target},'selected own node starts independent target '+f.binding['nodeId'])
        check(['spawn',f.binding['ipv4']] in f.calls and not any(c[:2]==['/bin/launchctl','bootstrap'] for c in f.calls),'up starts the bundled responder child without a plist')
        check(set(receipt['created'])=={'dns','serve'} and receipt['reused']==[],'created ownership recorded')
        phone_link.down(receipt,log,f);check(not f.running and f.entry is None,'down stops it: normal shutdown retires owned created resources')
        f=Fake(inst,False,{'TCPForward':inst[3]});receipt=up(f)
        check(receipt['created']==['dns'] and receipt['reused']==['serve'],'intentional Serve reuse distinguished')
        phone_link.down(receipt,log,f);check(not f.running and f.entry is None,'t519u shutdown still retires intentionally reused Serve')
    # The Owner's hand-made agent (exact legacy path) is booted out, never deleted, before our child binds.
    f=Fake(a,True);receipt=up(f)
    check(receipt and not f.loaded and len(f.running)==1 and ['/bin/launchctl','bootout',f'gui/{os.getuid()}/{phone_link.LABEL}'] in f.calls,'legacy exact-path agent booted out, then own child answers')
    phone_link.down(receipt,log,f);check(not f.loaded and not f.running,'shutdown never restarts the legacy agent')
    f=Fake(a,True);f.job_path='/private/tmp/foreign.plist';messages=[];receipt=up(f,lambda *a,**k:messages.append(str(a[0])))
    check(not receipt and f.loaded and f.entry is None and not any(c[:2]==['/bin/launchctl','bootout'] for c in f.calls),'port conflict keeps the route off with E-R3: a foreign job is left alone and Serve is never added')
    check(any('port is busy' in m for m in messages) and phone_link.status_path().exists(),'port conflict keeps the busy status for the Network page')
    f=Fake(a);receipt=up(f);check(receipt and not phone_link.status_path().exists(),'a new start clears an old busy status')
    phone_link.down(receipt,log,f)
    f=Fake(a);f.dns_line='';f.child_writes=True;check(not up(f) and not f.running and not phone_link.status_path().exists(),'a failed start never leaves an answering status behind')
    f=Fake(a);f.child_writes=True;receipt=up(f);check(receipt and phone_link.status_path().exists(),'a running child keeps its status')
    phone_link.down(receipt,log,f);check(not phone_link.status_path().exists(),'Shut down removes the status')
    f=Fake(a,True);f.fail_stop=True;receipt=up(f)
    check(not receipt and f.loaded and not f.children,'unconfirmed legacy retirement refuses before starting a child')
    for change in ('node','tailnet','ip','not-running','unknown','foreign','drift'):
        f=Fake(a)
        if change=='node':f.status['Self']['ID']='foreign_node'
        if change=='tailnet':f.status['CurrentTailnet']['MagicDNSSuffix']='foreign.ts.net'
        if change=='ip':f.status['Self']['TailscaleIPs']=['100.99.1.1']
        if change=='not-running':f.status['BackendState']='NeedsLogin'
        if change=='unknown':f.unknown=True
        if change=='foreign':f.entry={'TCPForward':'127.0.0.1:9999'}
        if change=='drift':f.sel={**f.sel,'configSha256':'0'*64}
        before=(f.loaded,f.entry);receipt=up(f)
        check(not receipt and (f.loaded,f.entry)==before and not f.children,'refuses without mutation: '+change)
    f=Fake(a);f.fail_serve=True;receipt=up(f);check(not receipt and f.children and not f.running,'failed setup stops the newly started name service')
    f=Fake(a);receipt=up(f);f.entry={'TCPForward':'127.0.0.1:9999'};phone_link.down(receipt,log,f);check(f.entry is not None and not f.running,'shutdown preserves replaced foreign Serve')
    f=Fake(a);f.sel={**f.sel,'personalAccess':None};check(not up(f) and not f.calls,'unselected mode cannot touch tools')
    f=Fake(a);receipt=up(f);f.fail_stop=True;f.children[0].stubborn=True;messages=[];phone_link.down(receipt,lambda *a,**k:messages.append(str(a[0])),f)
    check(f.running and f.entry is not None and any('unconfirmed' in m for m in messages),'failed tool retirement is reported unconfirmed, never silent success')
    check(f.children[0].signals==['TERM','KILL'],'a child that ignores TERM gets KILL, then is reported unconfirmed')
    f.children[0].stubborn=False;f.children[0].alive=False
    # A CLI can create a resource before returning failure or timing out.
    # The before/after status witnesses, not rc==0 alone, determine rollback custody.
    # The name service child: a spawn failure leaves nothing; a silent or early-exiting child is stopped and never trusted;
    # a child that cannot be stopped is reported unconfirmed.
    for outcome in ('spawn-fails','silent','exits','unknown-line','cleanup-fails'):
        f=Fake(a);messages=[]
        if outcome=='spawn-fails':f.spawn_error=True
        if outcome=='silent':f.dns_line=''
        if outcome=='exits':f.dns_exits=True
        if outcome=='unknown-line':f.dns_line='something else'
        if outcome=='cleanup-fails':f.dns_line='';f.stubborn=True
        receipt=up(f,lambda *a,**k:messages.append(str(a[0])))
        check(receipt is None and f.entry is None and not any('route ready' in m for m in messages),'partial dns '+outcome+' never claims readiness or adds Serve')
        if outcome=='cleanup-fails':
            check(f.running and any('unconfirmed' in m for m in messages),'partial dns cleanup-fails preserves the uncertain child and reports unconfirmed')
            f.children[0].stubborn=False;f.children[0].alive=False
        else:
            check(not f.running and not any('unconfirmed' in m for m in messages),'partial dns '+outcome+' leaves no child running')
    for outcome in ('nonzero','timeout','foreign','unknown','cleanup-fails'):
        class Partial(Fake):
            def __call__(self,args,**kw):
                result=super().__call__(args,**kw)
                if args[1:3]==['serve','--bg']:
                    if outcome=='foreign':self.entry={'TCPForward':'127.0.0.1:9999'}
                    if outcome=='unknown':self.unknown=True
                    if outcome=='cleanup-fails':self.fail_stop=True
                    if outcome=='timeout':raise phone_link.subprocess.TimeoutExpired(args,15)
                    return types.SimpleNamespace(returncode=1,stdout=result.stdout)
                return result
        f=Partial(a);messages=[];receipt=up(f,lambda *a,**k:messages.append(str(a[0])))
        phone_link.down(receipt,log,f)
        check(receipt is None and not any('route ready' in m for m in messages) and not f.running,'partial serve '+outcome+' never claims readiness and stops the child')
        if outcome in ('nonzero','timeout'):
            check(f.entry is None and not any('unconfirmed' in m for m in messages),'partial serve '+outcome+' reobserves and retires exact new resource')
        else:
            check(f.entry is not None and any('unconfirmed' in m for m in messages),'partial serve '+outcome+' preserves uncertain/foreign state and reports unconfirmed')
    for part in ('serve',):
        observer='serve_443';original=getattr(phone_link,observer)
        class ObservationFailure(Fake):
            def __call__(self,args,**kw):
                result=super().__call__(args,**kw)
                if args[1:3]==['serve','--bg']:
                    def unavailable(*a,**k):raise ValueError('synthetic observation failure')
                    setattr(phone_link,observer,unavailable)
                    return types.SimpleNamespace(returncode=1,stdout=result.stdout)
                return result
        try:
            f=ObservationFailure(a);messages=[];receipt=up(f,lambda *a,**k:messages.append(str(a[0])))
            check(receipt is None and f.entry is not None and any('unconfirmed' in m for m in messages),'rollback observation exception preserves resource and reports unconfirmed: '+part)
        finally:setattr(phone_link,observer,original)
    # Exercise the actual launcher's host-entry caller through readiness and finally.
    # Native/controller, child, port and route tools are all doubles; only disposable files are real.
    import contextlib, launcher, identity_selection, qualification, host_entry
    from unittest import mock
    for handoff in (True, False):
        f=Fake(a);selected=[];ended=[];old_cwd=Path.cwd();release=root/('release-'+str(handoff));(release/'node_modules/tsx/dist').mkdir(parents=True);(release/'node_modules/tsx/dist/loader.mjs').write_text('// synthetic')
        real_up,real_down=phone_link.up,phone_link.down
        def start(log, *, selection):
            selected.append(selection);phone_link.start_dns=f.spawn;return real_up(log,f,selection=selection)
        def stop(receipt,log):
            ended.append(receipt);real_down(receipt,log,f)
        def ready(*a,**k):
            if not handoff:launcher.requested_exit=True
            return handoff
        lane=types.SimpleNamespace(close=lambda:None,close_writer=lambda:None)
        raw=types.SimpleNamespace(directory=release/'attempt-synthetic',diagnostic_hint=lambda:'synthetic',settle=lambda outcome:types.SimpleNamespace(settled=True,capture_complete=True))
        launcher.requested_exit=False
        try:
            with contextlib.ExitStack() as st:
                patches=[(launcher,'ROOT',release),(identity_selection,'select',lambda _:f.sel),(qualification,'require_free_ports',lambda:None),
                  (launcher,'layer_one_scope',lambda _: (root,root)),(launcher,'hold_layer_one_locks',lambda *a,**k:(0,None)),
                  (launcher,'port_busy',lambda _:False),(launcher,'resolve_owned_node',lambda _: '/synthetic/node'),
                  (launcher,'resolve_frontend',lambda _:None),(launcher, 'packaged_tool_environment', lambda *args: {'ZEROOS_RECOVERY_OBSERVER_PATH':'/synthetic/observer','ZEROOS_RECOVERY_OBSERVER_SHA256':'a'*64}),
                   (launcher,'fixed_recovery_observer',lambda _:('/synthetic/observer','a'*64)),
                  (launcher,'build_run_environment',lambda *a:{}),(launcher,'volume_identity_environment',lambda *a:{}),
                  (launcher,'RawLogRetention',lambda _:types.SimpleNamespace(begin=lambda **k:raw)),(launcher,'launch_commands',lambda *a,**k:[]),
                  (launcher,'handoff_browser_when_ready',ready),(launcher,'identity_explicitly_disabled',lambda:False),
                  (launcher,'poll_owned_lifecycle',lambda **k:{'lifecycle':'off','shutdownComplete':True}),
                  (launcher,'ControllerIntents',lambda *a,**k:None),(launcher.ControllerStartupPublisher,'from_stderr',lambda:None),
                  (host_entry.HostLane,'from_controller',lambda _, *, defer: lane if defer else None),(launcher,'log',log),
                  (phone_link,'up',start),(phone_link,'down',stop),
                  (launcher.subprocess,'Popen',lambda *a,**k:(_ for _ in ()).throw(AssertionError('real child forbidden')))]
                for target,name,value in patches:st.enter_context(mock.patch.object(target,name,value))
                result=launcher.main(browser_handoff=False,profile='packaged-desktop',start_zeroos=True,controller_intents=True,host_entry=True)
            check(result==0 and selected==([f.sel] if handoff else []) and len(ended)==int(handoff),'actual launcher passes selected configuration only after readiness and retires receipt in finally: '+str(handoff))
            check(not f.running and f.entry is None,'actual launcher leaves no created route after shutdown/abort')
        finally:os.chdir(old_cwd);launcher.requested_exit=False
    f=Fake(a);cfg=Path(f.sel['configurationDirectory'])/'config.json';v=json.loads(cfg.read_text());v['privateConnection'].pop('routeBinding');v['privateConnection']['version']=1;raw=json.dumps(v);cfg.write_text(raw);f.sel={**f.sel,'configSha256':hashlib.sha256(raw.encode()).hexdigest()};check(not up(f) and not f.calls,'v1 remains readable but never adopts whichever Self is logged in')
    # The real spawner: release Python, isolated, the bundled script, the route's address and the status path only.
    seen=[]
    class Popen:
        def __init__(self,argv,**kw):seen.append((argv,kw));self.stdout=types.SimpleNamespace(readline=lambda n:b'ready\n',close=lambda:None,fileno=lambda:0)
    old_popen,old_select=phone_link.subprocess.Popen,phone_link.select.select
    phone_link.subprocess.Popen=Popen;phone_link.select.select=lambda r,w,x,t:(r,[],[])
    try:child,line=real_start_dns(phone_link.selected_route(Fake(b).sel))
    finally:phone_link.subprocess.Popen,phone_link.select.select=old_popen,old_select
    argv,kw=seen[0]
    check(line=='ready' and argv==[sys.executable,'-I','-B',str(phone_link.SCRIPTS/'zeroos_dns.py'),'--ipv4',b[1]['ipv4'],'--status',str(phone_link.status_path()),'--parent',str(os.getpid())],'child runs the bundled responder with the launcher Python, as the launcher user, and stops when this launcher is gone (review F1)')
    check(kw.get('stdin') is phone_link.subprocess.DEVNULL and kw.get('close_fds') is True and not any(k in kw for k in ('user','group','preexec_fn','start_new_session','env')),'no setuid, no other user, same session and environment as the launcher')
    responder=phone_link.SCRIPTS/'zeroos_dns.py'
    check(responder.is_file() and not responder.stat().st_mode & 0o6000,'the responder file is plain (no setuid/setgid bit)')
    print('TOTAL',checks,'PASS')
finally:
    phone_link.os.access=old_access;shutil.rmtree(root)
