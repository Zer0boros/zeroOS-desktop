"""Connected 204 release rehearsal with native packaging and synthetic Apple signing observations."""
import plistlib
import struct
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile

# The worker runs in a separate process because its audit hook is process-wide.
import unittest

def presenter_icon_compile(source, renderer):
    return ['/usr/bin/xcrun', 'swiftc', '-swift-version', '5', '-target', 'arm64-apple-macos13.0', '-O',
            '-module-name', 'ZeroOSIcon', '-module-cache-path', str(renderer.parent/'cache'),
            '-file-prefix-map', str(source)+'=.', '-debug-prefix-map', str(source)+'=.', '-framework', 'AppKit',
            str(source/'native/zer0/assets/render-icon.swift'), '-o', str(renderer)]


def presenter_icon_renderer(renderer, parent):
    stage = renderer.parent.parent
    return (renderer.name == 'render' and renderer.parent.name == 'icon' and stage.parent == parent
            and stage.name.startswith('.zeroos-presenter-') and renderer.resolve() == renderer)


def presenter_icon_commands(source, renderer):
    icon = renderer.parent
    master = icon/'zeroOS-1024.png'
    yield [str(renderer), str(source/'native/zeroos/assets/zeroOS-icon.svg'), str(master)]
    for size in (16, 32, 128, 256, 512):
        for suffix, scale in (('', 1), ('@2x', 2)):
            yield [str(renderer), str(master), str(icon/'zeroOS.iconset'/f'icon_{size}x{size}{suffix}.png'), str(size*scale)]


def tool_fence(source, work, test_root, presenter_parent=lambda: None):
    renderer = None
    # The diagnostic refuses credential access, actual signing and Apple submission even on an unexpected path.
    def fence(event, args):
        nonlocal renderer
        if event != 'subprocess.Popen':
            return
        executable = os.fsdecode(args[0])
        binary = Path(executable).name
        parent = presenter_parent()
        if parent is not None and executable == '/usr/bin/xcrun' and args[1][1:2] == ['swiftc']:
            argv = list(map(os.fsdecode, args[1]))
            output = Path(argv[-1])
            if (renderer is None and args[2:] == (None, None) and presenter_icon_renderer(output, parent)
                    and argv == presenter_icon_compile(source, output)):
                renderer = output
                return
            raise RuntimeError('Disallowed installer icon compile')
        if parent is not None and binary in ('render', 'render-icon'):
            argv = list(map(os.fsdecode, args[1]))
            if (renderer is not None and executable == str(renderer) and args[2:] == (None, None)
                    and presenter_icon_renderer(renderer, parent) and argv in presenter_icon_commands(source, renderer)
                    and all(Path(value).resolve() == Path(value) for value in argv[1:3])):
                return
            raise RuntimeError('Disallowed installer icon render')
        if list(args[1]) == ['/usr/bin/file','-b','--mime-type','-']:
            return
        if args[0]=='/usr/bin/xcrun' and args[1][1]=='swiftc':
            return
        if args[0]=='/usr/bin/iconutil' and args[1][1:3] in (['-c','icns'],['-c','iconset']):
            return
        if args[0]=='/usr/bin/sandbox-exec' and args[1][1]=='-p' and args[1][2]==(source/'scripts/deny-build-network.sb').read_text():
            inner = list(map(str,args[1][3:]))
            if inner[:2]==['/usr/bin/xcrun','clang'] or (Path(inner[0]).is_relative_to(work/'stage-4-apps') and inner[1:5]==['-I','-B','-S',str(source/'scripts/installer_owned_issuer_freeze.py')]):
                return
        if args[0] == '/usr/bin/env':
            argv = list(args[1])
            options = ['/usr/bin/env','TZ=UTC','/usr/bin/ditto','-c','-k','--norsrc','--keepParent']
            if len(argv) == len(options)+2 and argv[:-2] == options:
                outer = Path(argv[-2])
                temporary = outer.parent.parent
                if (temporary.parent == Path('/private/tmp') and temporary.name.startswith('zeroos-outer-')
                        and argv[-2:] == [str(temporary/'stage/Install zeroOS.app'),str(work/'stage-7-submitted.zip')]):
                    return
        if args[0]=='/usr/bin/ditto' and list(map(str,args[1][1:-2])) in (['-c','-k','--norsrc','--keepParent'],['-x','-k']):
            return
        supervisor='import os,subprocess,sys\nstatus = subprocess.run(sys.argv[2:]).returncode\nos.write(int(sys.argv[1]), b"1" if status == 0 else b"0")\n'
        if args[0]==sys.executable and list(args[1][1:6])==['-I','-S','-B','-c',supervisor] and str(args[1][7])=='/usr/bin/hdiutil':
            return
        if binary in ('render','render-icon') and Path(args[0]).resolve().is_relative_to(test_root):
            return
        if binary not in ('git','clang','hdiutil','xcrun','check') or (binary=='xcrun' and args[1][1]!='clang'):
            raise RuntimeError('Disallowed external tool: '+binary)
    return fence


class ConnectedRelease(unittest.TestCase):
    def test_outer_archive_and_icon_tool_fence(self):
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        scripts = Path(__file__).resolve().parent
        sys.path.insert(0, str(scripts))
        try:
            import installer_release_image
            from installer_release_command import AppleTools
        finally:
            sys.path.pop(0)
        work = Path('/private/tmp/fixture-work')
        outer = Path('/private/tmp/zeroos-outer-12345678/stage/Install zeroOS.app')
        output = work/'stage-7-submitted.zip'
        tools = SimpleNamespace(workspace=work, inputs={'outerRolePolicySha256':'a'*64}, _run=Mock())
        with patch.object(installer_release_image,'_outer_projection'):
            AppleTools.pack_outer(tools,outer,output)
        args = list(tools._run.call_args.args)
        self.assertEqual(args, ['/usr/bin/env','TZ=UTC','/usr/bin/ditto','-c','-k','--norsrc','--keepParent',
                                str(outer),str(output)])
        fence = tool_fence(scripts.parent,work,work.parent)
        fence('subprocess.Popen',(args[0],args,None,None))
        cases = {
            'other variable':[args[0],'LANG=C',*args[2:]],
            'extra variable':[*args[:2],'LANG=C',*args[2:]],
            'other zone':[args[0],'TZ=Europe/Brussels',*args[2:]],
            'other ditto':[*args[:2],'/tmp/ditto',*args[3:]],
            'extra option':[*args[:-2],'--rsrc',*args[-2:]],
            'extra operand':[*args,'extra'],
            'release-folder scratch':[*args[:-2],str(work/'zeroos-outer-12345678/stage/Install zeroOS.app'),args[-1]],
            'different source':[*args[:-2],str(work/'elsewhere.app'),args[-1]],
            'different output':[*args[:-1],str(work/'another.zip')],
            'mismatched argv zero':['env',*args[1:]],
        }
        for label,argv in cases.items():
            with self.subTest(label=label), self.assertRaisesRegex(RuntimeError,'Disallowed external tool: env'):
                fence('subprocess.Popen',('/usr/bin/env',argv,None,None))

        with tempfile.TemporaryDirectory(prefix='zeroos-outer-', dir='/private/tmp') as temporary:
            checkout = scripts.parent
            parent = Path(temporary)/'stage'
            icon = parent/'.zeroos-presenter-fixture'/'icon'
            icon.mkdir(parents=True)
            renderer = icon/'render'
            compile_argv = presenter_icon_compile(checkout, renderer)
            master, *resizes = presenter_icon_commands(checkout, renderer)
            active_parent = parent
            fence = tool_fence(checkout, work, work/'test-root', lambda: active_parent)

            def check(argv, executable=None, env=None):
                fence('subprocess.Popen', (executable or argv[0], argv, None, env))

            with self.assertRaisesRegex(RuntimeError, 'Disallowed installer icon render'):
                check(master)
            for argv in ([*compile_argv[:-1], str(parent/'render')],
                         [*compile_argv[:-2], '-D', 'EXTRA', *compile_argv[-2:]],
                         [*compile_argv[:-3], str(checkout/'other.swift'), *compile_argv[-2:]]):
                with self.subTest(compile=argv), self.assertRaisesRegex(RuntimeError, 'Disallowed installer icon compile'):
                    check(argv)
            check(compile_argv)
            check(master)
            for argv in resizes:
                check(argv)
            cases = (
                (str(icon/'render-icon'), master, None),
                (str(renderer), master[:1] + [str(checkout/'other.svg'), master[-1]], None),
                (str(renderer), master[:-1] + [str(parent/'zeroOS-1024.png')], None),
                (str(renderer), master[:-1] + [str(icon.parent.parent/'.zeroos-presenter-sibling/icon/zeroOS-1024.png')], None),
                (str(renderer), master + ['extra'], None),
                (str(renderer), [str(icon/'render-icon'), *master[1:]], None),
                (str(renderer), resizes[0][:-1] + ['17'], None),
                (str(renderer), [*resizes[0][:-2], str(icon/'zeroOS.iconset/other.png'), resizes[0][-1]], None),
                (str(renderer), master, {'PATH': '/usr/bin'}),
            )
            for executable, argv, env in cases:
                with self.subTest(render=argv, executable=executable, env=env), self.assertRaisesRegex(RuntimeError, 'Disallowed installer icon render'):
                    check(argv, executable, env)
            (icon/'zeroOS-1024.png').symlink_to(parent/'outside.png')
            with self.assertRaisesRegex(RuntimeError, 'Disallowed installer icon render'):
                check(master)
            (icon/'zeroOS-1024.png').unlink()
            active_parent = None
            with self.assertRaisesRegex(RuntimeError, 'Disallowed external tool: render'):
                check(master)

    def test_eight_connected_stages(self):
        # The production CLI uses 022. The synthetic checkout and stage workers must match it.
        self.addCleanup(os.umask, os.umask(0o022))
        repo = Path(__file__).resolve().parents[1]
        supplier = Path(os.environ['ZEROOS_CONNECTED_FIXTURE_RUNTIME']).resolve(strict=True)
        with tempfile.TemporaryDirectory(prefix='zeroos-connected-',dir='/private/tmp') as scratch:
            root = Path(scratch)
            # 205 X10: the release command refuses a build folder the Mac marked (provenance). Report
            # that setup condition first instead of after both phases' setup.
            sys.path.insert(0, str(Path(__file__).resolve().parent))
            try:
                from installer_checkpoint_walk import _Native
            finally:
                sys.path.pop(0)
            probe = root/'provenance-probe'
            probe.mkdir()
            fd = os.open(probe, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                marked = _Native().attribute_lengths(fd)
            finally:
                os.close(fd)
            probe.rmdir()
            if marked:
                self.fail('SETUP NOT PASS: this parent process marks new folders (%s). Run the connected group from '
                          'a provenance-clean parent, for example a headless launchd job.'
                          % ', '.join(sorted(name.decode(errors='replace') for name, _ in marked)))
            checkout = root/'source'
            if (repo/'.git').exists():
                subprocess.run(['/usr/bin/git','clone','--quiet','--shared','--no-checkout',str(repo),str(checkout)],check=True)
                revision = subprocess.check_output(['/usr/bin/git','-C',str(repo),'rev-parse','HEAD'],text=True).strip()
                subprocess.run(['/usr/bin/git','-C',str(checkout),'checkout','--quiet','--detach',revision],check=True)
            else:
                self.assertTrue((repo/'.zeroos-source-package').is_file())
                shutil.copytree(repo,checkout,symlinks=True,ignore=shutil.ignore_patterns('node_modules','.git'))
                subprocess.run(['/usr/bin/git','init','-q',str(checkout)],check=True)
                subprocess.run(['/usr/bin/git','-C',str(checkout),'add','--all'],check=True)
                subprocess.run(['/usr/bin/git','-C',str(checkout),'-c','user.name=Fixture','-c','user.email=fixture@invalid','commit','-qm','Source package fixture'],check=True)
            for phase in ('reference','sitting'):
                subprocess.run([sys.executable,'-I','-B',str(Path(__file__).resolve()),'--worker',str(checkout),str(supplier),str(root),phase],
                               check=True,cwd=root,timeout=8*600+90,env={'HOME':str(root),'TMPDIR':str(root),'PATH':'/usr/bin:/bin:/usr/sbin:/sbin'})
            receipt = next((root/'sitting/zeroOS-release').glob('*/SIGNING-RECEIPT.json'))
            body = json.loads(receipt.read_bytes())
            self.assertEqual([e[1] for e in body['events'] if e[0]=='complete'],list(range(1,9)))
            self.assertFalse((receipt.parent/'owner-sitting.json').exists())
            downloads = root/'sitting/Downloads'
            name = 'zeroOS-204.dmg'
            self.assertEqual({p.name for p in downloads.iterdir()},
                             {name, name+'.sha256', name+'.SIGNING-RECEIPT.json'})
            image_pin = hashlib.sha256((downloads/name).read_bytes()).hexdigest()
            self.assertEqual((downloads/(name+'.sha256')).read_text(), image_pin+'  '+name+'\n')
            self.assertEqual((downloads/(name+'.SIGNING-RECEIPT.json')).read_bytes(), receipt.read_bytes())


if __name__=='__main__' and '--worker' not in sys.argv:
    unittest.main()

if __name__=='__main__':
    source, suppliers, test_root = [Path(arg).resolve(strict=True) for arg in sys.argv[2:5]]
    phase = sys.argv[5]
    scripts = source/'scripts'
else:
    scripts = Path(__file__).resolve().parent
sys.path.insert(0, str(scripts))
import desktop_release as desktop
import installer_release_command as command
from frontend_resources import write_manifest
from installer_checkpoint_walk import _Native
from unittest.mock import patch
import installer_release_freeze as freeze
import installer_owned_sign_release as signed
import installer_release_native as native
from installer_release_freeze import dependency_rows
from rollback_kit import encoded, inventory, inventory_digest

fixture = runpy.run_path(str(scripts/'installer-release-command.test.py'))
digest = lambda data: hashlib.sha256(data).hexdigest()


def write_policy(workspace, scope, tree, rows, category, release_id, **plans):
    # 205 X6: the committed producer writes every build role policy.
    from installer_release_inputs import role_policy
    return role_policy(workspace, scope, tree, rows, category, digest(b'fixture reference'), release_id,
                       **plans)


class ReferenceReady(Exception):
    pass


class FixtureTools(command.AppleTools):
    presenter_parent = None

    def stage_presenter(self, source, outer, **options):
        self.presenter_parent = Path(outer).parent
        try:
            return super().stage_presenter(source, outer, **options)
        finally:
            self.presenter_parent = None

    def build_helper(self, plan, **options):
        # The stage already admitted the recipe; provide the synthetic signed helper at its normal path.
        import key_helper_pin as helper
        import installer_official_helper_pin as official
        viewer=options['viewer']
        path=viewer/helper.HELPER_RELATIVE
        shutil.copyfile(source/helper.SOURCE_BINARY,path)
        path.chmod(0o755)
        raw=path.read_bytes()
        code=helper.code_signature(raw)
        lock=official.canonical_lock(digest(raw),plan['helperGeneration'],plan['minimumPeerBuild'])
        (viewer/'Contents/Resources'/official.COMPONENT_RESOURCE).write_bytes(lock)
        return dict(schema=2,kind='developer-id',team=options['signing'].team,role='helper',
                    identifier=code['identifier'],helperVersion=4,arch='arm64',size=len(raw),
                    sha256=digest(raw),cdhash=code['cdhash'],codeDirectoryFlags=code['flags'],componentLockSHA256=digest(lock))

    def sign_python(self, seed, output, signing, certificate):
        shutil.copytree(seed,output,symlinks=True)
        resource = output / freeze.FRAMEWORK / 'Resources/Python.app/Contents/_CodeSignature/CodeResources'
        resource.parent.mkdir(mode=0o755)
        resource.write_bytes(b'fixture seal')

    def sign_runtime_leaf(self, path, inputs):
        with path.open('ab') as stream:
            stream.write(b'fixture-signature')
        return dict(sha256=desktop.sha(path),cdhash=desktop.sha(path)[:40],team=inputs['expected'].team)

    def bundle_control(self, app, team):
        assert team == 'FIXTUREABC' and app.is_dir()
        return digest(b'fixture bundle control')

    def _run(self, *args, **kwargs):
        cert_prefix = '--extract-certificates='
        if args[:2] == ('/usr/bin/codesign','--display') and any(v.startswith(cert_prefix) for v in args):
            prefix = next(v[len(cert_prefix):] for v in args if v.startswith(cert_prefix))
            Path(prefix+'0').write_bytes(b'N431 synthetic helper certificate')
            return b''
        if args[:2] == ('/usr/bin/codesign','--verify'):
            return b''
        if args[:2] == ('/usr/bin/codesign','--display'):
            return plistlib.dumps(native.SUPPLIER_ENTITLEMENTS)
        return super()._run(*args, **kwargs)

    def seal_delivery(self,bundle,role,inputs):
        assert role in ('outer','carrier') and inputs['expected'].team=='FIXTUREABC'
        seal=bundle/'Contents/_CodeSignature/CodeResources'
        seal.parent.mkdir()
        seal.write_bytes(('fixture seal for '+role).encode())

    def verify_delivery(self,bundle,role,inputs,manifest_pin):
        from installer_finder_delivery import CARRIER
        assert inputs['expected'].team=='FIXTUREABC'
        assert (bundle/'Contents/_CodeSignature/CodeResources').read_bytes()==('fixture seal for '+role).encode()
        carrier=bundle if role=='carrier' else bundle/'Contents/Resources/Installer'/CARRIER
        assert plistlib.loads((carrier/'Contents/Info.plist').read_bytes())['IncomingManifestSHA256']==manifest_pin
        return command.measure(carrier)[:40] if role=='carrier' else None

    def pack_outer(self,outer,output):
        # Keep the first rehearsal's actual inventory for constructing independent fixture approvals.
        reference=test_root/'reference-outer'
        if phase=='reference':
            shutil.copytree(outer,reference,symlinks=True)
            raise ReferenceReady
        return super().pack_outer(outer,output)

    def submit(self,path):
        import uuid
        assert path.is_file()
        return str(uuid.uuid4())

    def wait(self,identifier):
        return 'accepted'

    def log(self,identifier,destination):
        destination.write_bytes(encoded(dict(id=identifier,status='Accepted')))

    def staple(self,path):
        if path.is_dir():
            (path/'Contents/CodeResources').write_bytes(b'fixture ticket')

    def ticket(self,path):
        if path.is_dir():
            return desktop.sha(path/'Contents/CodeResources')
        return digest(b'fixture validated ticket'+bytes.fromhex(desktop.sha(path)))

    def sign_image(self,path,certificate):
        assert certificate==self.inputs['certificate'] and path.is_file()

    def verify_image(self,path,expected):
        assert expected==self.inputs['expected'] and path.is_file()

    def runtime_inputs(self, release):
        admitted = super().runtime_inputs(release)
        print('Stage 2 real source_inputs accepted the approved plain inventory, projection, frontend, role policy, source and AI lock.')
        return admitted


def run(home):
    rev = subprocess.check_output(['git','-C',source,'rev-parse','HEAD'],text=True).strip()
    work = home/'zeroOS-release'/rev
    downloads = home/'Downloads'
    inputs_file = home/'fixture-inputs.json'
    if inputs_file.exists():
        values = json.loads(inputs_file.read_bytes())
        python_pin = inventory_digest(inventory(Path(values['pythonSeed'])))
    else:
        work.mkdir(parents=True)
        for folder in (home,work.parent,work):
            folder.chmod(0o700)
        downloads = home/'Downloads'
        downloads.mkdir()
        (work/'role-inputs').mkdir()
        values = fixture['inputs_value'](source=rev,sourceCheckout=str(source),signing=fixture['signing']('FIXTUREABC'))
        # S3 review C7: stage 1 recomputes these two from the checkout.
        values['locks'].update(fixture['release_locks'](source))
        values['certificate'] = hashlib.sha1(b'N431 synthetic helper certificate').hexdigest().upper()
        import installer_release_issuer as issuer
        profile=work.parent/issuer.PROFILE_NAME
        profile.write_bytes(b'synthetic issuer profile')
        values['signing']['entitlementProfile']=desktop.sha(profile)
        tree = work/values['qualifiedRuntime']
        python = tree/'runtime/python'
        supplier_python = suppliers/'runtime/python'
        if inventory_digest(inventory(supplier_python)) != freeze.PRE_SIGN_PIN:
            raise ValueError('The fixture requires the pinned unsigned supplier Python.')
        framework = supplier_python/freeze.FRAMEWORK
        stdrel = Path('lib/python3.12')
        inspect = "import json,marshal,pathlib,sys; print(json.dumps([m.__file__.split('lib/python3.12/')[-1] for m in sys.modules.values() if getattr(m,'__file__',None)]))"
        used = json.loads(subprocess.check_output([str(framework/'bin/python3.12'),'-I','-B','-S','-c',inspect],text=True))
        resources = {stdrel/name for name in used if (framework/stdrel/name).is_file()} | {stdrel/'LICENSE.txt',stdrel/'encodings/ascii.py'}
        for name in sorted(resources):
            target = python/freeze.FRAMEWORK/name
            target.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(framework/name,target)
        modules = python/freeze.FRAMEWORK/stdrel/'fixture_modules'
        modules.mkdir()
        for i in range(501):
            (modules/('module_%03d.py'%i)).write_text('value = 204\n')
        shutil.copytree(supplier_python/'notices',python/'notices')
        for name in sorted(freeze.RELEASE_NATIVE):
            leaf = python / freeze.FRAMEWORK / name
            leaf.parent.mkdir(parents=True,exist_ok=True)
            if name in ('Python','bin/python3.12','Resources/Python.app/Contents/MacOS/Python') or Path(name) in resources:
                shutil.copyfile(framework/name,leaf)
            else:
                leaf.write_bytes(struct.pack('<8I',0xfeedfacf,0x0100000c,0,6,1,16,0,0)+struct.pack('<4I',0x1d,16,48,16)+b'fixture-sign-hdr')
            leaf.chmod(0o755)
        launcher = python/'bin/zeroos-python'
        launcher.parent.mkdir(parents=True)
        launcher.write_bytes(b'fixture launcher')
        launcher.chmod(0o755)
        python_rows = inventory(python)
        python_pin = inventory_digest(python_rows)
        print('Fixture Python:', len(python_rows), 'rows;', sum(r.get('bytes', 0) for r in python_rows), 'bytes', python_pin)
        values['pythonSeed'] = str(python)
        for name in (native.NODE,native.ARCHIVE,native.PACKAGE):
            dest = tree/name
            dest.parent.mkdir(parents=True,exist_ok=True)
            # Native supplier pins cover folder modes as well as file bytes.
            subprocess.run(['/bin/cp','-cRp',str(suppliers/name),str(dest)],check=True)
        for name in (native.CONSTANTS,native.MANIFEST,native.ARCHIVE_LOCK):
            dest = tree/name
            dest.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(source/name,dest)
        for name in ('package-lock.json','native/zer0/FrontendServer.swift','native/zer0/FrontendServiceMain.swift'):
            dest=tree/name
            dest.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(source/name,dest)
        observer='coding-recovery-observer-'+desktop.sha(source/'server/native/coding-check-helper.c')
        dest=tree/'.zeroos-runtime'/observer
        dest.parent.mkdir()
        shutil.copyfile(suppliers/'.zeroos-runtime'/observer,dest)
        dest.chmod(0o700)
        helper = work/values['frontendHelper']
        helper.parent.mkdir(parents=True)
        helper.write_bytes(bytes.fromhex('cffaedfe')+b'fixture frontend helper')
        helper.chmod(0o755)
        frontend = tree/'frontend'
        frontend.mkdir()
        for entry in ('index.html','zer0.html'):
            (frontend/entry).write_text('<html></html>')
        values['frontendDigest'] = write_manifest(frontend)['digest']
        values['frontendHelperSha256'] = desktop.sha(helper)
        (tree/'frontend-service.json').write_bytes(encoded(dict(schema=1,digest=values['frontendDigest'],
                                                                helperSha256=values['frontendHelperSha256'])))
        rows = inventory(tree)
        manifest = tree.parent/'release-inventory.json'
        desktop.write_release_inventory(tree,manifest)
        values['qualifiedInventorySha256'] = desktop.sha(manifest)
        lock = work/values['aiRuntimeLock']
        case = unittest.TestCase()
        try:
            workspace = runpy.run_path(str(scripts/'installer-runtime-assembly.test.py'))['BuildWorkspace'](case)
            shutil.copytree(workspace.inputs, lock.parent, symlinks=True)
        finally:
            case.doCleanups()
        values['aiRuntimeLockSha256'] = desktop.sha(lock)
        values['locks']['rolePolicy'] = write_policy(work,'',tree,dependency_rows(rows),'locked-dependency',values['releaseProfile']['releaseID'])
        mount = home/'image-fixture'
        reference=test_root/'reference-outer'
        mount.mkdir()
        mount.chmod(0o755)
        outer=mount/'Install zeroOS.app'
        if phase=='reference':
            ticket = outer/'Contents/CodeResources'
            ticket.parent.mkdir(parents=True)
            ticket.write_bytes(b'fixture ticket')
            values['outerRolePolicySha256']=write_policy(work,'outer',outer,inventory(outer),'apple-signing-metadata',values['releaseProfile']['releaseID'])
            values['imageRolePolicySha256']=write_policy(work,'image',mount,inventory(mount),'apple-signing-metadata',values['releaseProfile']['releaseID'])
        else:
            subprocess.run(['/bin/cp','-cR',str(reference),str(outer)],check=True)
            values['outerRolePolicySha256'] = write_policy(
                work,'outer',outer,inventory(outer),None,values['releaseProfile']['releaseID'],
                qualified_runtime=(tree,rows),source_checkout=source,ai_lock=(lock,values['aiRuntimeLockSha256']))
            ticket=outer/'Contents/CodeResources'
            ticket.write_bytes(b'fixture ticket')
            with tempfile.TemporaryDirectory(dir=home) as scratch:
                ref=Path(scratch)/'reference.dmg'
                mounted=Path(scratch)/'volume'
                mounted.mkdir()
                subprocess.run(['/usr/bin/hdiutil','create','-fs','APFS','-format','UDZO','-volname','Fixture reference','-srcfolder',str(mount),str(ref)],check=True,stdout=subprocess.DEVNULL)
                subprocess.run(['/usr/bin/hdiutil','attach',str(ref),'-readonly','-verify','-mount','required','-mountpoint',str(mounted),'-noautoopen','-nobrowse','-plist'],check=True,stdout=subprocess.DEVNULL)
                try:
                    assert inventory(mounted)==inventory(mount)
                    values['imageRolePolicySha256']=write_policy(
                        work,'image',mounted,inventory(mounted),None,values['releaseProfile']['releaseID'],
                        qualified_runtime=(tree,rows),source_checkout=source,ai_lock=(lock,values['aiRuntimeLockSha256']))
                finally:
                    subprocess.run(['/usr/bin/hdiutil','detach',str(mounted)],check=True,stdout=subprocess.DEVNULL)
        image_inventory = home/'inventory.json'
        image_inventory.write_bytes(encoded(inventory(mount)))
        values.update(imageInventory=str(image_inventory),imageInventorySha256=desktop.sha(image_inventory))
        case = runpy.run_path(str(scripts/'installer-s4-emitter.test.py'))['BuildTests']()
        case.setUp()
        try:
            (work/'s4-plan.json').write_bytes(encoded(case.plan))
            values.update(s4PlanDigest=desktop.sha(work/'s4-plan.json'),**case.checkpoint)
        finally:
            case.doCleanups()
        paths = subprocess.check_output(['git','-C',source,'ls-files','-z']).decode().split(chr(0))
        hashes = {p:desktop.sha(source/p) for p in paths if p and not desktop.excluded_from_product_inventory(p)}
        values['releaseProfile'].update(schema=3,productCommit=rev,
            productTree=subprocess.check_output(['git','-C',source,'rev-parse','HEAD^{tree}'],text=True).strip(),
            launcherSha256=hashes['scripts/launcher.py'], controllerIntentsSha256=hashes['scripts/controller_intents.py'],
            productInventorySha256=desktop.source_inventory_digest(hashes),identity=dict(schema=2,mode='production-required',
            scope='production',binding='login-record-v1',namespace=None,workspace='zeroos-qualification'))
        # 205 X4: the committed producer writes the approved engine lock that stage 5 enforces.
        from installer_release_engine import reference_lock
        lock = reference_lock(source, values['signing'], values['releaseProfile'], values['engineVersion'])
        (work/'engine-lock.json').write_bytes(lock)
        values['locks']['engineLock'] = digest(lock)
        inputs_file.write_bytes(encoded(values))
    inputs = command.load_inputs(encoded(values))
    tools = FixtureTools(source, inputs, work)
    sys.addaudithook(tool_fence(source, work, test_root, lambda: tools.presenter_parent))
    try:
        def binding(staged, signing):
            native = {n:desktop.sha(staged/'runtime/python'/freeze.FRAMEWORK/n) for n in freeze.RELEASE_NATIVE}
            return dict(version='3.12.14',team=signing['team'],native=native,
                        launcherSha256=desktop.sha(staged/'runtime/python/bin/zeroos-python'))
        def verify_artifact(actual,expected,role,path):
            assert actual == expected and expected.team == 'FIXTUREABC'
            if role=='outer':
                assert (path/'Contents/_CodeSignature/CodeResources').read_bytes()==b'fixture seal for outer'
            elif role == 'helper':
                assert desktop.sha(path) == desktop.sha(source/'native/zer0/helper/zer0-key-helper')
            else:
                assert role in ('zeroOS.app','ZER0.app') and Path(path).name == role
                assert (Path(path)/'Contents/_CodeSignature/CodeResources').read_bytes() == b'synthetic official resource seal'
        import installer_official_helper_pin as helper_pin
        import key_helper_pin
        def helper_observation(fd, requirement):
            raw=os.pread(fd,os.fstat(fd).st_size,0)
            code=key_helper_pin.code_signature(raw)
            return helper_pin.HelperSignature(helper_pin.compiled_helper_requirement(inputs['expected']),
                                               True,digest(raw),code['cdhash'])

        native_run = subprocess.run
        def signing_run(argv,*args,**kwargs):
            if str(argv[0])!='/usr/bin/codesign':
                return native_run(argv,*args,**kwargs)
            target=Path(argv[-1]).resolve(strict=True)
            assert target.is_relative_to(test_root)
            if '--verify' in argv:
                return subprocess.CompletedProcess(argv,0,b'',b'')
            if '--sign' in argv and argv[argv.index('--sign')+1]=='-' and target.suffix=='.app':
                seal=target/'Contents/_CodeSignature/CodeResources'
                seal.parent.mkdir(exist_ok=True)
                seal.write_bytes(b'synthetic ad-hoc resource seal')
                return subprocess.CompletedProcess(argv,0,b'',b'')
            if '--sign' in argv and argv[argv.index('--sign')+1].lower()==inputs['certificate'].lower() and target.name in ('zeroOS.app','ZER0.app'):
                seal=target/'Contents/_CodeSignature/CodeResources'
                seal.write_bytes(b'synthetic official resource seal')
                return subprocess.CompletedProcess(argv,0,b'',b'')
            if '--display' in argv and target.name in ('zeroOS.app','ZER0.app'):
                if '--verbose=4' in argv:
                    return subprocess.CompletedProcess(argv,0,b'',b'CodeDirectory v=20500 size=120 flags=0x10000(runtime)\n')
                if '--entitlements' in argv:
                    ent={'com.apple.security.device.audio-input':True} if target.name=='ZER0.app' else {}
                    return subprocess.CompletedProcess(argv,0,plistlib.dumps(ent),b'')
                if '--verbose=2' in argv:
                    return subprocess.CompletedProcess(argv,0,'','Timestamp=Synthetic\n')
            raise RuntimeError('Unmodeled synthetic codesign operation: '+str(argv[1:3]))
        import installer_official_package_build as package_build
        import installer_release_issuer as issuer
        def issuer_pins(out, expected):
            entry = package_build.issuer_entry(out)
            bundle, version = package_build.public_issuer_bundle(entry)
            pin = desktop.sha(bundle/package_build.ISSUER_PROFILE)
            assert pin == expected.entitlement_profile
            measured = desktop.sha(entry)
            return int(version), dict(issuerSHA256=measured,issuerCDHash=measured[:40],issuerProfileSHA256=pin)
        def seal_issuer(out, inputs, profile):
            assert desktop.sha(profile)==inputs['expected'].entitlement_profile
            bundle=out/issuer.ISSUER_APP
            shutil.copyfile(profile,bundle/issuer.ISSUER_PROFILE)
            v,pins=issuer_pins(out,inputs['expected'])
            return dict(engineVersion=str(v),**pins)
        def ticket_check(outer):
            assert (outer/'Contents/CodeResources').read_bytes()==b'fixture ticket'
        with patch.object(package_build,'_check_stapled_ticket',ticket_check), patch.object(package_build,'verify_official_artifact',verify_artifact), patch.object(issuer,'sign_issuer',seal_issuer), patch.object(package_build,'_issuer_pins',issuer_pins), patch('installer_official_package.verify_official_artifact',verify_artifact), patch('installer_owned_signed_python.measure_signed_python',binding), patch.object(helper_pin,'observe_signature',helper_observation), patch.object(subprocess,'run',signing_run), patch('installer_signing_trust.verify_official_artifact',verify_artifact), patch.object(freeze, 'PRE_SIGN_PIN', python_pin), patch.object(freeze, 'sign_runtime_leaf',lambda tools,path,inputs,**kwargs:tools.sign_runtime_leaf(path,inputs)), patch.object(signed, 'measure_signed_python', binding), patch('installed_controller_handoff.code_directory_hash',lambda path:desktop.sha(path)[:40]):
            import signal
            def announce(line):
                if line.startswith('Stage '):
                    signal.alarm(600)
                print(line)
            command.release_204(work,downloads,inputs,tools,say=announce)
            signal.alarm(0)
    finally:
        # 205 X10: a progress report never replaces the first refusal. The caller checks the
        # receipt and the published files itself.
        try:
            receipt = json.loads((work/'SIGNING-RECEIPT.json').read_bytes())
            print('Completed stages:',[e[1] for e in receipt['events'] if e[0]=='complete'])
            print('Published files:',len(list(downloads.iterdir())))
        except (OSError, ValueError, KeyError, TypeError, IndexError) as error:
            print('No progress report:', type(error).__name__)


if __name__ == '__main__':
    home = test_root/phase
    home.mkdir(mode=0o700)
    os.environ['HOME'] = str(home)
    try:
        run(home)
    except ReferenceReady:
        if phase != 'reference':
            raise
        receipt=next((home/'zeroOS-release').glob('*/SIGNING-RECEIPT.json'))
        assert [e[1] for e in json.loads(receipt.read_bytes())['events'] if e[0]=='complete']==list(range(1,7))
    else:
        assert phase=='sitting'
