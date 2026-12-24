"""Schema-3 package contract on disposable files and explicit synthetic signer observations."""
from contextlib import ExitStack
from hashlib import sha256
from pathlib import Path
import json
import os
import plistlib
import runpy
import shutil
import tempfile
import unittest
from unittest.mock import patch

from rollback_kit import inventory, inventory_digest


class OfficialPackageTests(unittest.TestCase):
    def setUp(self):
        scope = tempfile.TemporaryDirectory(prefix='zeroos-official-package-')
        self.addCleanup(scope.cleanup)
        self.root = Path(scope.name).resolve()

    def test_absent_compile_authority_leaves_candidate_untouched(self):
        import installer_official_package_build as build
        viewer = self.root/'ZER0.app'
        viewer.mkdir()
        for record in (None, {}, {'generation':4, 'minimumPeerBuild':69110}):
            with self.subTest(record=record), self.assertRaisesRegex(ValueError, 'S4'):
                build.prepare_component(viewer, None, record)
        self.assertEqual(list(viewer.iterdir()), [])

    def test_kind_two_projects_exact_rows_and_checks_both_generated_resources(self):
        import installer_official_package as package
        import native_installation as installation
        generated = {'Contents/Resources/zeroos-controller.json': b'controller',
                     'Contents/Resources/zeroos-cutover.json': b'cutover'}
        for app in installation.APPS:
            resources = self.root/app/'Contents/Resources'
            resources.mkdir(parents=True)
            (resources/'zeroos-key-helper-component.json').write_bytes(b'lock')
        for path, content in generated.items():
            (self.root/'zeroOS.app'/path).write_bytes(content)
        actual = {name: inventory(self.root/name) for name in installation.APPS}
        tagged = [{'app': app, **row} for app in sorted(installation.APPS) for row in actual[app]
                  if (app, row['path']) not in {('zeroOS.app', name) for name in generated}]
        self.assertEqual(package.kind_two_digest(actual, generated), inventory_digest(tagged))
        with self.assertRaises(ValueError):
            package.kind_two_digest(actual, {**generated, next(iter(generated)):b'other'})
        original = package.kind_two_digest(actual, generated)
        (self.root/'ZER0.app/Contents/Resources/zeroos-key-helper-component.json').write_bytes(b'new lock')
        actual['ZER0.app'] = inventory(self.root/'ZER0.app')
        self.assertNotEqual(package.kind_two_digest(actual, generated), original)

    def test_final_manifest_cannot_be_issued_from_an_asserted_floor(self):
        import installer_official_package_build as build
        with self.assertRaisesRegex(ValueError, 'S4'):
            build.write_manifest(self.root, {}, None, {}, {'generation':4,'minimumPeerBuild':1})
        self.assertEqual(list(self.root.iterdir()), [])

class HeldPackageTests(unittest.TestCase):
    def setUp(self):
        import desktop_release as desktop
        import installer_official_package as package
        import installer_official_package_build as build
        import installer_official_helper_pin as helper
        import installer_public_delivery as delivery
        import key_helper_pin
        import native_installation as installation
        from installer_update_policy import _encoded, _target
        from installer_release_description import DESCRIPTION_MEMBER, decode
        from installer_issuer_runtime import ISSUER_ID
        from installer_public_signing import public_signing_line
        self.package = package
        self.build = build
        self.delivery = delivery
        self.fx = runpy.run_path(str(Path(__file__).with_name('installer-public-delivery-binding.test.py')))['PublicDeliveryBindingTests']()
        self.fx.setUp()
        self.addCleanup(self.fx.doCleanups)
        scope = ExitStack()
        self.addCleanup(scope.close)
        self.value, self.members = self.fx._supplied_inputs()
        profile = self.value['releaseProfile']
        self.root = self.fx.payload
        self.runtime = self.root/'releases'/profile['releaseID']
        self.expected = public_signing_line(self.fx.expected)

        def put(root, path, raw):
            dest = root/path
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(raw)
            return sha256(raw).hexdigest()
        source = self.value['sourceBinding']['controllerSourceHashes']
        swift = 'native/zeroos/ControllerRelease.swift'
        source[swift] = put(self.runtime, swift, b'synthetic controller source')
        self.value['installationProfile']['controllerReleaseSourceSha256'] = source[swift]
        self.value['installationProfile']['installationToolSha256'] = put(self.runtime, 'scripts/native_installation.py', b'adapter')
        product = {swift:source[swift]}
        self.stage_dependencies(profile, product)
        put(self.runtime, 'product-source-inventory.json', installation.encoded(product))
        profile['productInventorySha256'] = desktop.source_inventory_digest(product)
        profile['controllerIntentsSha256'] = put(self.runtime, 'scripts/controller_intents.py', b'intents')
        backend = put(self.runtime, 'backend-release.json', b'{"fixture":true}')
        startup = put(self.runtime, 'scripts/controller_startup.py', b'start')
        runtime_rows = inventory(self.runtime)
        if getattr(self,'dependency_case','') == 'ai-case-variant':
            # A signed inventory can encode both spellings even on a case-insensitive test volume.
            runtime_rows.append(dict(path='AI-Runtime/lib/x.py',type='file',mode=0o444,
                                     bytes=0,sha256=sha256(b'').hexdigest()))
            runtime_rows.sort(key=lambda row: row['path'])
        proof = desktop.release_inventory_bytes(runtime_rows)
        inventory_pin = put(self.root, 'release-inventory.json', proof)
        self.value['runtimeInventorySha256'] = inventory_pin
        generated = {
            package._CONTROLLER:installation.encoded({'schema':2, 'layout':'application-support','releaseID':profile['releaseID'],
                'frontendDigest':profile['frontendDigest'],'runtimeInventorySha256':inventory_pin,
                'backendManifestSha256':backend,'controllerIntentsSha256':profile['controllerIntentsSha256'],'controllerStartupSha256':startup}),
            package._CUTOVER:installation.encoded({'schema':2,'releaseID':profile['releaseID'],'frontendDigest':profile['frontendDigest'],
                'inventorySHA256':inventory_pin,'qualification':False,'issuer':{'identifier':ISSUER_ID,'minimumEngine':2}}),
        }
        for name, raw in generated.items():
            put(self.root/'zeroOS.app', name, raw)
        for app in installation.APPS:
            put(self.root/app, 'Contents/Info.plist', plistlib.dumps({
                'CFBundleVersion':profile['buildVersion'], 'CFBundlePackageType':'APPL','CFBundleExecutable':Path(app).stem,
                'CFBundleIdentifier':self.fx.expected['identifiers'][app], 'ZeroOSIdentity':desktop.native_identity_policy(profile['identity'])}))
            put(self.root/app, 'Contents/MacOS/'+Path(app).stem, b'synthetic executable')
        put(self.root/'ZER0.app','Contents/Resources/zer0-release.json',installation.encoded({
            'schema':2,'releaseID':profile['releaseID'],'frontendDigest':profile['frontendDigest']}))
        binary = runpy.run_path(str(Path(__file__).with_name('key-helper-pin.test.py')))['synthetic_helper']()
        digest = put(self.root/'ZER0.app', key_helper_pin.HELPER_RELATIVE, binary)
        self.helper = self.root/'ZER0.app'/key_helper_pin.HELPER_RELATIVE
        self.helper.chmod(0o755)
        cdhash = key_helper_pin.code_signature(binary)['cdhash']
        floor_delta = getattr(self, 'floor_delta', None)
        floor = 17 if floor_delta is None else int(profile['buildVersion']) + floor_delta
        lock_bytes = helper.canonical_lock(digest, 4, floor)
        lock_path = 'Contents/Resources/zeroos-key-helper-component.json'
        lock_sha = put(self.root/'ZER0.app', lock_path, lock_bytes)
        # The component writer publishes this lock as 0644 before the app is measured.
        (self.root/'ZER0.app'/lock_path).chmod(0o644)
        self.s4 = (4,floor,digest)
        pin = {'schema':2,'kind':'developer-id','role':'helper','team':self.expected.team,
               'identifier':key_helper_pin.IDENTIFIER,'helperVersion':4,'arch':'arm64','size':len(binary),
               'sha256':digest,'cdhash':cdhash,'codeDirectoryFlags':key_helper_pin.REQUIRED_FLAGS,'componentLockSHA256':lock_sha}
        self.value['keyHelper'] = pin
        self.value['apps'] = {name: inventory(self.root/name) for name in installation.APPS}
        desc = decode(self.members[DESCRIPTION_MEMBER])
        desc['target'] = _target(profile, inventory_pin, self.value['matchedManifestSha256'])
        desc['appsPayloadSha256'] = package.kind_two_digest(self.value['apps'], generated)
        self.members[DESCRIPTION_MEMBER] = _encoded(desc)
        self.value['releaseDescriptionSHA256'] = put(self.fx.entry.parents[1]/'Resources', DESCRIPTION_MEMBER, self.members[DESCRIPTION_MEMBER])
        self.fx._publish_bytes(installation.encoded(self.value))

        # Mac signer/profile observations and the external runtime closure are synthetic. All package,
        # role/cutover joins, manifests, product bindings, directory and file observations below are real.
        self.app_checks = scope.enter_context(patch.object(package,'_verify_app_signature'))
        scope.enter_context(patch.object(helper.trust,'verify_official_artifact'))
        scope.enter_context(patch.object(helper,'compiled_helper_requirement',return_value=b'fixture requirement'))
        scope.enter_context(patch.object(helper,'observe_signature',return_value=helper.HelperSignature(b'fixture requirement',True,digest,cdhash)))
        scope.enter_context(patch.object(delivery,'self_cdhash',return_value=self.value['cutover']['issuerCDHash']))
        self.issuer_check = scope.enter_context(patch.object(delivery,'verify_public_issuer'))
        def fixture_release(runtime, proof, *, profile, context, _fresh_package_fd=None):
            if _fresh_package_fd is not None:
                self.assertTrue(os.path.samestat(os.fstat(_fresh_package_fd), self.root.lstat()))
            rows = desktop._pristine_inventory(runtime, _fresh_package_fd)
            if context != 'pristine' or desktop.release_inventory_bytes(rows) != proof.read_bytes():
                raise ValueError('Synthetic closure differs.')
        self.release_check = scope.enter_context(patch.object(package,'verify_release',side_effect=fixture_release))
        import installer_issuer_runtime as issuer
        scope.enter_context(patch.object(issuer, 'verified_framework', side_effect=lambda release: release/issuer.FRAMEWORK))
        self.issuer_runtime = scope.enter_context(patch.object(package, 'verify_portable_runtime', wraps=issuer.verify_portable_runtime))

    def stage_dependencies(self, profile, product):
        import installer_issuer_runtime as issuer
        from rollback_kit import encoded

        qualified_scope = tempfile.TemporaryDirectory(prefix='zeroos-package-qualified-')
        self.addCleanup(qualified_scope.cleanup)
        qualified = Path(qualified_scope.name)
        variant = getattr(self, 'dependency_case', '')
        if variant.startswith('ai-'):
            self.stage_ai(variant)
        if variant.startswith('p3-notice-'):
            from installer_runtime_members import P3_NOTICE_PATH
            name = P3_NOTICE_PATH.replace('v1.104.7','v1.104.0') if variant=='p3-notice-version' else P3_NOTICE_PATH
            data = (Path(__file__).resolve().parents[1]/P3_NOTICE_PATH).read_bytes()
            if variant == 'p3-notice-bytes':
                data += b'changed'
            file = self.runtime/name
            file.parent.mkdir(parents=True)
            file.write_bytes(data)
            file.chmod(0o755 if variant=='p3-notice-mode' else 0o644)
            product[name] = sha256(data).hexdigest()
        vendor_name = 'attr_spec.js' if variant == 'qualified-issuer-module' else 'index.js'
        vendor = Path('node_modules/@peculiar/asn1-x509-attr/build/cjs')/vendor_name
        (qualified/vendor).parent.mkdir(parents=True)
        (qualified/vendor).write_bytes(b'export const attribute = 1;')
        from installer_owned_native_paths import RELEASE_NATIVE,ISSUER_LOAD_ORDER
        base=Path('runtime/python/Python.framework/Versions/3.12')
        pins={}
        for leaf in RELEASE_NATIVE:
            path=qualified/base/leaf
            path.parent.mkdir(parents=True,exist_ok=True)
            data=('synthetic native '+leaf).encode()
            path.write_bytes(data)
            pins[leaf]=sha256(data).hexdigest()
        shim=qualified/'runtime/python/bin/zeroos-python'
        shim.parent.mkdir()
        shim.write_bytes(b'synthetic launcher')
        profile['ownedPython']={'version':'3.12.14','team':self.expected.team,'native':pins,'launcherSha256':sha256(shim.read_bytes()).hexdigest()}
        for name in ('runtime', 'node_modules'):
            shutil.copytree(qualified/name, self.runtime/name, dirs_exist_ok=True)
        runtime_rows = inventory(qualified)
        content_digest = inventory_digest(runtime_rows)
        envelope = {'schema': 1, 'files': runtime_rows, 'digest': content_digest}
        if variant == 'old-privacy-scan-field':
            # 205 X22: the qualified inventory format is closed; an old scan receipt field is refused.
            envelope['dependencyPrivacyScan'] = {
                'version': 1, 'kind': 'qualified-dependency-privacy-scan', 'qualifiedFilesSHA256': content_digest,
                'status': 'PASS', 'reportSHA256': sha256(b'independent synthetic qualification report').hexdigest()}
        evidence = encoded(envelope)
        profile['qualifiedInventorySha256'] = sha256(evidence).hexdigest()
        (self.runtime/'qualified-input-inventory.json').write_bytes(evidence)
        if variant == 'extra-own-file':
            added = self.runtime/'node_modules/local/verification.test.js'
            added.parent.mkdir()
            added.write_bytes(b'local test resource')
            product[str(added.relative_to(self.runtime))] = sha256(added.read_bytes()).hexdigest()
        own_hashes = product if variant == 'own-claim-on-dependency' else self.value['sourceBinding']['controllerSourceHashes']
        if variant in ('own-claim-on-dependency', 'controller-claim-on-dependency'):
            own_hashes[str(vendor)] = sha256((self.runtime/vendor).read_bytes()).hexdigest()
        portable = self.root/issuer.ISSUER_APP/issuer.ISSUER_RUNTIME
        portable.mkdir(parents=True, exist_ok=True)
        for name in ISSUER_LOAD_ORDER:
            source=qualified/base/name
            dest=portable/name
            dest.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(source,dest)
            dest.chmod(0o555)
        if variant == 'changed-issuer-mode':
            (portable/'Python').chmod(0o755)

    def stage_ai(self, variant):
        from rollback_kit import encoded
        fixture = runpy.run_path(str(Path(__file__).with_name('installer-runtime-contents.test.py')))
        rows = fixture['runtime_rows']()
        vendor = 'lib/site-packages/spec.py'
        rows.append(fixture['regular'](vendor))
        if variant == 'ai-tool':
            rows.append(fixture['regular']('lib/installer_release_command.py'))
        if variant == 'ai-venv':
            rows.append(fixture['alias']('bin/python', 'python3.12'))
            descriptor = fixture['descriptor'](rows, layout='venv', interpreter='bin/python')
        else:
            descriptor = fixture['descriptor'](rows)
        if variant == 'ai-missing':
            rows.pop()
        if variant == 'ai-extra':
            rows.append(fixture['regular']('lib/extra.py'))
        ai = self.runtime/'ai-runtime'
        for row in rows:
            path = ai/row['path']
            if row['type'] == 'directory':
                path.mkdir()
            elif row['type'] == 'symlink':
                path.symlink_to(row['target'])
                os.lchmod(path, row['mode'])
            else:
                path.write_bytes(b'changed' if variant == 'ai-byte' and row['path'] == vendor else b'fixture')
                path.chmod(0o555 if variant == 'ai-mode' and row['path'] == vendor else row['mode'])
        for row in reversed(rows):
            if row['type'] == 'directory':
                (ai/row['path']).chmod(row['mode'])
        if variant != 'ai-no-descriptor':
            (self.runtime/'ai-runtime.json').write_bytes(encoded(descriptor))
        if variant == 'ai-first-party':
            (self.runtime/'scripts/local.test.py').touch()

    def verify(self):
        with self.delivery._held_delivery(self.fx.expected) as opened:
            return self.package.verify_held_package(opened, self.members)

    def test_complete_synthetic_target_joins_both_apps_runtime_issuer_and_helper(self):
        manifest, incoming, running = self.verify()
        self.assertEqual(self.value, manifest)
        self.assertEqual(self.root, incoming[0])
        self.assertEqual(2, running['engine'])
        self.assertEqual([call.args[0].name for call in self.app_checks.call_args_list], ['zeroOS.app','ZER0.app'])
        self.assertEqual(self.runtime, self.issuer_runtime.call_args.args[1])
        self.issuer_check.assert_called_once()

    def test_issuer_python_must_match_manifest_team_before_portable_copy(self):
        from installer_public_signing import SigningTrustError
        from copy import deepcopy
        manifest = deepcopy(self.value)
        manifest['releaseProfile']['ownedPython']['team'] = 'WRONGTEAM0'
        with self.assertRaises(SigningTrustError):
            self.package._verify_issuer_dependencies(self.root, self.runtime, {}, None, manifest)
        self.issuer_runtime.assert_not_called()

    def test_desktop_requires_each_build_204_python_pin(self):
        import desktop_release as desktop
        from installer_owned_native_paths import RELEASE_NATIVE
        profile = self.value['releaseProfile']
        expected = {'runtime/python/Python.framework/Versions/3.12/'+name:
                    profile['ownedPython']['native'][name] for name in RELEASE_NATIVE}
        expected['runtime/python/bin/zeroos-python'] = profile['ownedPython']['launcherSha256']
        self.assertEqual(desktop.python_pins(profile), expected)

    def test_matched_app_inventory_refuses_included_test_resource(self):
        from rollback_kit import inventory
        from installer_public_signing import SigningTrustError

        app = self.root/'zeroOS.app'
        planted = app/'Contents/Resources/check.test.js'
        planted.write_bytes(b'ordinary resource')
        self.value['apps'][app.name] = inventory(app)
        with self.assertRaises(SigningTrustError):
            self.package._verified_apps(self.root, self.value, self.expected, self.runtime, 2)
        self.app_checks.assert_not_called()

    def test_extra_test_resource_in_issuer_is_rejected(self):
        import os
        from installer_public_signing import SigningTrustError

        issuer_contents = self.fx.entry.parents[1]
        (issuer_contents/'Resources'/'qualification.fixture.json').write_bytes(b'{}')
        with self.assertRaises(SigningTrustError):
            directory = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY)
            try:
                self.package._stamp(directory)
            finally:
                os.close(directory)

    def test_changed_adapter_refuses_before_app_signatures(self):
        (self.runtime/'scripts/native_installation.py').write_bytes(b'different')
        with self.assertRaises(ValueError):
            self.verify()
        self.app_checks.assert_not_called()

    def test_missing_helper_and_changed_product_refuse(self):
        self.helper.unlink()
        with self.assertRaises(ValueError):
            self.verify()

    def test_changed_membership_during_an_otherwise_valid_check_refuses(self):
        self.issuer_runtime.side_effect = lambda *_: (self.root/'changed').write_bytes(b'changed')
        with self.assertRaises(ValueError):
            self.verify()

    def test_wrong_description_projection_never_returns_a_verified_target(self):
        from installer_release_description import DESCRIPTION_MEMBER, decode
        from installer_update_policy import _encoded
        import native_installation as installation
        desc = decode(self.members[DESCRIPTION_MEMBER])
        desc['appsPayloadSha256'] = 'f'*64
        raw = _encoded(desc)
        self.members[DESCRIPTION_MEMBER] = raw
        (self.fx.entry.parents[1]/'Resources'/DESCRIPTION_MEMBER).write_bytes(raw)
        self.value['releaseDescriptionSHA256'] = sha256(raw).hexdigest()
        self.fx._publish_bytes(installation.encoded(self.value))
        with self.assertRaises(ValueError):
            self.verify()

    def test_journaled_stage_six_materializes_a_clean_install_only_package(self):
        for scenario in ('positive','stage4','stage5','engine','lock','plan','inputs','helper','source','copy','late','collision','viewer'):
            with self.subTest(scenario=scenario):
                self.exercise_journaled_stage_six(scenario)

    def exercise_journaled_stage_six(self, scenario):
        import json
        import desktop_release as desktop
        import installer_release_command as command
        import installer_s4_emitter as emitter
        from installer_issuer_runtime import ISSUER_APP
        from installer_release_description import DESCRIPTION_MEMBER, clean_install_description
        from rollback_kit import encoded
        scope = tempfile.TemporaryDirectory()
        self.addCleanup(scope.cleanup)
        work = Path(scope.name).resolve()
        pair = work/'stage-4-apps'
        issued = work/'stage-5-issuer'
        out = work/'stage-6-package'
        profile = self.value['releaseProfile']
        rid = profile['releaseID']
        pair.mkdir()
        issued.mkdir()
        for app in ('zeroOS.app','ZER0.app'):
            shutil.copytree(self.root/app,pair/app)
        shutil.copytree(self.root/'releases',pair/'releases',symlinks=True)
        shutil.copytree(self.root/ISSUER_APP,issued/ISSUER_APP)
        runtime = pair/'releases'/rid
        pf = runtime/'scripts/release-profiles'/(rid+'.json')
        pf.parent.mkdir()
        pf.write_bytes(encoded(profile))
        proof = pair/'release-inventory.json'
        proof.write_bytes(desktop.release_inventory_bytes(inventory(runtime)))
        helper = self.value['keyHelper']
        matched = dict(productSourceCommit=profile['productCommit'],productSourceTree=profile['productTree'],
                       controllerSourceHashes=self.value['sourceBinding']['controllerSourceHashes'],
                       productionSigning=dict(team=self.expected.team, keyHelper=helper, minimumEngine=2))
        if scenario=='source':
            matched['productSourceCommit']='a'*40
        if scenario=='lock':
            from installer_official_helper_pin import canonical_lock
            lock = pair/'ZER0.app/Contents/Resources/zeroos-key-helper-component.json'
            lock.write_bytes(canonical_lock(helper['sha256'],self.s4[0],int(self.s4[1])+1))
        matched_file = pair/'paired-build-manifest.json'
        matched_file.write_bytes(encoded(matched))
        pair_pin, inventory_pin = command.measure(matched_file), command.measure(proof)
        generated = {}
        for path, key in ((self.package._CONTROLLER,'runtimeInventorySha256'),(self.package._CUTOVER,'inventorySHA256')):
            file = pair/'zeroOS.app'/path
            value = json.loads(file.read_bytes())
            value[key] = inventory_pin
            from native_installation import encoded as package_encoded
            generated[path] = package_encoded(value)
            file.write_bytes(generated[path])
        apps = {name:inventory(pair/name) for name in ('zeroOS.app','ZER0.app')}
        description = clean_install_description(dict(releaseProfile=profile,matchedManifestSha256=pair_pin,
                 runtimeInventorySha256=inventory_pin),self.package.kind_two_digest(apps,generated))
        mirror = issued/ISSUER_APP/'Contents/Resources'/DESCRIPTION_MEMBER
        mirror.write_bytes(description)
        fixture = runpy.run_path(str(Path(__file__).with_name('installer-s4-emitter.test.py')))['BuildTests']()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        config = emitter.configuration(self.expected.team,str(self.s4[1]))
        plan = dict(fixture.plan,minimumPeerBuild=self.s4[1],generatedConfiguration=config,
                    generatedConfigurationSHA256=sha256(config.encode()).hexdigest())
        plan_path = work/'s4-plan.json'
        plan_path.write_bytes(emitter.encoded(plan))
        options = runpy.run_path(str(Path(__file__).with_name('installer-release-command.test.py')))['inputs'](
            signing=self.fx.expected,s4PlanDigest=command.measure(plan_path),**fixture.checkpoint,
            releaseProfile={k:profile[k] for k in ('releaseID','buildVersion','productCommit','productTree')})
        release = command.Release(work, options, object())
        release.journal.create()
        stage_evidence = {1:{},2:dict(attempt=fixture.attempt,helper=helper),3:{},
            4:dict(matchedManifestSha256=pair_pin,runtimeInventorySha256=inventory_pin,team=self.expected.team,
                   keyHelper=helper['sha256']+':'+helper['cdhash'],minimumEngine=2),
            5:dict(descriptionSHA256=sha256(description).hexdigest(),engineVersion='2',**self.value['cutover'],
                   # 205 X4 + X9: stage 5 records the engine checked against the journaled lock.
                   engine=dict(lockSHA256=options['locks']['engineLock'],engineVersion='2',closureSHA256='e'*64,
                               authoritySHA256='f'*64,inputs={},nativeModules={}))}
        if scenario=='engine':
            stage_evidence[5]['engine']['lockSHA256']='0'*64
        if scenario=='helper':
            stage_evidence[2]['helper']={**helper,'cdhash':'d'*40}
        for brick in command.BRICKS[:5]:
            path = release.output(brick)
            record = path.with_name(path.name+'.evidence.json')
            record.write_bytes(encoded(dict(stage=brick.number,name=brick.name,**stage_evidence[brick.number])))
            if brick.number == 1:
                path.write_bytes(command._recorded_inputs(options))
            elif brick.number in (2,3):
                path.mkdir()
            release.journal.complete(brick.number,release.journal.state()['output'],command.measure(path),command.measure(record))
        if scenario!='positive':
            if scenario=='stage4':
                (pair/'changed-after-journal').write_bytes(b'changed')
            if scenario=='stage5':
                (issued/'changed-after-journal').write_bytes(b'changed')
            if scenario=='plan':
                revised=dict(plan,compilerIdentity=plan['compilerIdentity']+' alternate')
                emitter.plan_inputs(revised,self.expected,fixture.checkpoint,fixture.attempt,profile['buildVersion'])
                plan_path.write_bytes(emitter.encoded(revised))
            if scenario=='inputs':
                options['publishName']='alternate.dmg'
            if scenario=='viewer':
                with self.assertRaises(ValueError):
                    self.build._s4_inputs(release,pair/'ZER0.app',self.expected)
                return
            copy = shutil.copytree
            publish = self.build.write_manifest
            def changing_copy(src,dest,*args,**kwargs):
                if scenario in ('stage4','stage5','engine','helper','source'):
                    self.fail('Changed stage reached the copy step')
                result=copy(src,dest,*args,**kwargs)
                if scenario=='copy' and Path(src)==pair/'zeroOS.app':
                    (Path(dest)/'extra-file').write_bytes(b'changed during copy')
                return result
            def changing_source(*args,**kwargs):
                if scenario=='copy':
                    self.fail('Changed copy reached the manifest writer')
                self.assertFalse(out.exists(),'Public package became visible before final verification')
                pin=publish(*args,**kwargs)
                if scenario=='collision':
                    out.mkdir()
                if scenario=='late':
                    (pair/'changed-before-final-check').write_bytes(b'late change')
                return pin
            measurement = self.build._measure
            def measured_viewer(*args):
                if scenario in ('lock','inputs','plan'):
                    self.fail('Unapproved S4 inputs reached viewer measurement')
                return measurement(*args)
            with patch.object(self.build,'_measure',side_effect=measured_viewer), \
                 patch.object(shutil,'copytree',side_effect=changing_copy), \
                 patch.object(self.build,'write_manifest',side_effect=changing_source), \
                 patch.object(self.build,'_issuer_pins',return_value=(2,self.value['cutover'])):
                from restore_promotion import PromotionError
                with self.assertRaises(PromotionError if scenario=='collision' else ValueError):
                    command._package_stage(release,issued,out)
            self.assertEqual(list(work.glob('.stage-6-*')),[],'Private stage-6 output survived refusal')
            if scenario=='collision':
                self.assertEqual(list(out.iterdir()),[])
            if scenario in ('stage4','stage5','engine','source','helper'):
                self.assertFalse(out.exists(),'Invalid input reached package assembly')
            self.assertFalse((out/'installation-package.json').exists())
            return
        stage2 = work/'stage-2-leaves.evidence.json'
        original = stage2.read_bytes()
        stage2.write_bytes(b'{}')
        with self.assertRaises(ValueError):
            command._package_stage(release,issued,out)
        self.assertFalse(out.exists())
        stage2.write_bytes(original)
        plan_raw = plan_path.read_bytes()
        plan_path.write_bytes(plan_raw+b' ')
        with self.assertRaises(ValueError):
            command._package_stage(release,issued,out)
        self.assertFalse((out/'installation-package.json').exists())
        self.assertFalse(out.exists())
        plan_path.write_bytes(plan_raw)
        with patch.object(self.build,'_issuer_pins',return_value=(3,self.value['cutover'])):
            with self.assertRaises(ValueError):
                command._package_stage(release,issued,out)
        self.assertFalse((out/'installation-package.json').exists())
        self.assertFalse(out.exists())
        with patch.object(self.build,'_issuer_pins',return_value=(2,self.value['cutover'])):
            evidence = command._package_stage(release,issued,out)
        manifest = out/'installation-package.json'
        self.assertEqual(evidence,{'manifestSHA256':command.measure(manifest)})
        value = json.loads(manifest.read_bytes())
        self.assertEqual(value['keyHelper'],helper)
        self.assertEqual(value['releaseDescriptionSHA256'],command.measure(mirror))
        self.assertEqual(value['sourceBinding'],self.value['sourceBinding'])
        self.assertEqual(value['installationProfile'],self.value['installationProfile'])
        self.assertEqual(set(p.name for p in out.iterdir()),{'zeroOS.app','ZER0.app',ISSUER_APP,'releases','release-inventory.json','installation-package.json'})

    def test_frozen_release_places_the_kept_signed_helper_with_the_prior_pin(self):
        # 205 X32: a later release ships the prior release's signed helper bytes; nothing is compiled or signed,
        # and the measured pin (sha256:cdhash and component lock) is the prior release's productionSigning.keyHelper.
        import installer_official_helper_pin as helper
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-frozen-helper-')
        self.addCleanup(scratch.cleanup)
        kept = self.helper.read_bytes()
        plan = {'helperGeneration': 4, 'minimumPeerBuild': self.s4[1]}

        def viewer(name):
            app = Path(scratch.name).resolve()/name/'ZER0.app'
            (app/'Contents/Helpers').mkdir(parents=True)
            (app/'Contents/Resources').mkdir()
            return app
        placed = viewer('frozen')
        self.assertEqual(self.build.place_frozen_component(plan, raw=kept, viewer=placed, signing=self.expected),
                         self.value['keyHelper'])
        self.assertEqual((placed/'Contents/Helpers/zer0-key-helper').read_bytes(), kept)
        self.assertTrue(os.access(placed/'Contents/Helpers/zer0-key-helper', os.X_OK))
        self.assertEqual((placed/'Contents/Resources'/helper.COMPONENT_RESOURCE).read_bytes(),
                         helper.canonical_lock(self.s4[2], 4, self.s4[1]))
        with self.assertRaises(ValueError):
            self.build.place_frozen_component(plan, raw=kept, viewer=placed, signing=self.expected)
        moved = viewer('floor')
        pin = self.build.place_frozen_component({**plan, 'minimumPeerBuild': self.s4[1]+1}, raw=kept, viewer=moved,
                                                signing=self.expected)
        self.assertEqual(pin['sha256']+':'+pin['cdhash'], self.value['keyHelper']['sha256']+':'+self.value['keyHelper']['cdhash'])
        self.assertNotEqual(pin, self.value['keyHelper'])

    def test_build_measurement_and_manifest_share_the_same_final_synthetic_bytes(self):
        import native_installation as installation
        from installer_release_description import DESCRIPTION_MEMBER
        from unittest.mock import patch
        lock = self.root/'ZER0.app/Contents/Resources/zeroos-key-helper-component.json'
        lock.unlink()
        self.fx.manifest.unlink()
        # The S4 test substitute exists only here. Production has no S4 verifier.
        with patch.object(self.build, '_s4_inputs', return_value=self.s4), patch.object(
                self.build, '_issuer_pins', return_value=(2, self.value['cutover'])):
            self.assertEqual(self.value['keyHelper'], self.build.prepare_component(self.root/'ZER0.app', self.expected, object()))
            fields = {k:v for k,v in self.value.items() if k not in
                      {'schema','apps','keyHelper','runtimeInventorySha256','releaseDescriptionSHA256','cutover'}}
            pin = self.build.write_manifest(self.root, fields, self.expected, self.members, object())
        self.assertEqual(self.fx.manifest.read_bytes(), installation.encoded(self.value))
        self.assertEqual(pin, sha256(self.fx.manifest.read_bytes()).hexdigest())

class DependencyReceiverTests(unittest.TestCase):
    def package(self, variant):
        case = HeldPackageTests()
        self.addCleanup(case.doCleanups)
        case.dependency_case = variant
        case.setUp()
        return case

    def test_supplier_notice_is_verified_against_signed_runtime_rows(self):
        case = self.package('p3-notice-exact')
        self.assertEqual(case.package._verify_runtime(case.root, case.value), case.runtime)
        self.assertEqual(case.verify()[0], case.value)
        for changed in ('bytes','mode','version'):
            with self.subTest(changed=changed):
                case = self.package('p3-notice-'+changed)
                with self.assertRaises(case.package.SigningTrustError):
                    case.package._verify_runtime(case.root, case.value)
                case.release_check.assert_not_called()

    def test_ai_vendor_rows_join_held_package_and_image_evidence(self):
        from installer_image_build_inventory import _ai_members, _RELEASES
        case = self.package('ai-valid')
        self.assertEqual(case.package._verify_runtime(case.root, case.value), case.runtime)
        self.assertEqual(case.verify()[0], case.value)
        rid = case.value['releaseProfile']['releaseID']
        prefix = _RELEASES + rid + '/ai-runtime'
        entries = {}
        for row in inventory(case.runtime/'ai-runtime'):
            path = prefix if row['path'] == '.' else prefix+'/'+row['path']
            entries[path] = dict(row, path=path)
        descriptor = json.loads((case.runtime/'ai-runtime.json').read_bytes())
        self.assertEqual(_ai_members(entries, rid, descriptor['installedDigest']), set(entries))

    def test_case_variant_ai_row_refuses_before_physical_verification(self):
        case = self.package('ai-case-variant')
        for reader in (lambda: case.package._verify_runtime(case.root,case.value), case.verify):
            with self.subTest(reader=reader), self.assertRaises(ValueError):
                reader()
            case.release_check.assert_not_called()

    def test_unbound_ai_rows_and_prohibited_tools_refuse_at_both_boundaries(self):
        for variant in ('ai-no-descriptor','ai-descriptor-drift','ai-missing','ai-extra',
                        'ai-byte','ai-mode','ai-tool','ai-first-party'):
            with self.subTest(variant=variant):
                case = self.package(variant)
                if variant == 'ai-descriptor-drift':
                    path = case.runtime/'ai-runtime.json'
                    path.write_bytes(path.read_bytes().replace(b'26.2', b'26.3'))
                with self.assertRaises((ValueError, OSError)):
                    case.package._verify_runtime(case.root, case.value)
                case.release_check.assert_not_called()
                with self.assertRaises(ValueError):
                    case.verify()
                case.release_check.assert_not_called()

    def test_pinned_vendor_spec_and_flat_issuer_extension_are_admitted(self):
        case = self.package('qualified-issuer-module')
        self.assertEqual(case.verify()[0], case.value)
        case.issuer_runtime.assert_called_once()

    def test_own_file_under_dependencies_is_refused_with_matching_release_inventory(self):
        for variant in ('extra-own-file', 'own-claim-on-dependency', 'controller-claim-on-dependency'):
            with self.subTest(variant=variant):
                case = self.package(variant)
                with self.assertRaises(ValueError):
                    case.package._verify_runtime(case.root, case.value)
                with self.assertRaises(ValueError):
                    case.verify()
                case.app_checks.assert_not_called()

    def test_signed_inventory_with_an_extra_privacy_scan_field_is_refused(self):
        case = self.package('old-privacy-scan-field')
        with self.assertRaises(ValueError):
            case.verify()
        case.app_checks.assert_not_called()

    def test_issuer_native_copy_requires_public_producer_mode(self):
        case = self.package('changed-issuer-mode')
        with self.assertRaises(ValueError):
            case.verify()
        case.app_checks.assert_not_called()


class ShippedPeerFloorTests(unittest.TestCase):
    def pair(self, floor_delta):
        case = HeldPackageTests()
        case.floor_delta = floor_delta
        self.addCleanup(case.doCleanups)
        case.setUp()
        return case

    def publish(self, case):
        # The observed compiler and Apple signatures are fixture-only, as in HeldPackageTests.
        # The real build measurement, final component lock and publication path are exercised.
        case.fx.manifest.unlink()
        fields = {k:v for k,v in case.value.items() if k not in
                  {'schema','apps','keyHelper','runtimeInventorySha256','releaseDescriptionSHA256','cutover'}}
        with patch.object(case.build, '_s4_inputs', return_value=case.s4), patch.object(
                case.build, '_issuer_pins', return_value=(2, case.value['cutover'])):
            return case.build.write_manifest(case.root, fields, case.expected, case.members, object())

    def test_receiver_accepts_equal_and_above_floor(self):
        for delta in (0, -1):
            with self.subTest(floor_delta=delta):
                case = self.pair(delta)
                self.assertEqual(case.verify()[0], case.value)

    def test_writer_accepts_equal_and_above_floor(self):
        for delta in (0, -1):
            with self.subTest(floor_delta=delta):
                case = self.pair(delta)
                self.assertEqual(self.publish(case), sha256(case.fx.manifest.read_bytes()).hexdigest())

    def test_receiver_refuses_peer_one_build_below_component_floor(self):
        case = self.pair(1)
        with self.assertRaises(ValueError):
            case.verify()

    def test_writer_refuses_peer_one_build_below_component_floor_before_publication(self):
        case = self.pair(1)
        with self.assertRaises(ValueError):
            self.publish(case)
        self.assertFalse(case.fx.manifest.exists())


class UnsignedImageTests(unittest.TestCase):
    def setUp(self):
        # Create the synthetic public stage under the release command's mask.
        self.addCleanup(os.umask, os.umask(0o022))
        import installer_official_package_build as build
        self.build = build
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.stage = self.root/'stage'
        self.outer = self.stage/'Install zeroOS.app'
        self.installer = self.outer/'Contents/Resources/Installer'
        manifest = b'{"fixture":true}\n'
        members = {
            'Contents/MacOS/zeroos-installer': b'fixture executable',
            'Contents/Resources/Installer/payload/ZeroOSInstaller.app/Contents/MacOS/installer-entry': b'fixture issuer',
            'Contents/Resources/Installer/payload/installation-package.json': manifest,
            'Contents/Resources/Installer/Update Authentication.bundle/Contents/Info.plist': plistlib.dumps({
                'CFBundleIdentifier':'local.zeroos.update-delivery', 'CFBundlePackageType':'BNDL', 'CFBundleVersion':'2',
                'IncomingManifestSHA256':sha256(manifest).hexdigest()}, fmt=plistlib.FMT_BINARY),
        }
        for path in ('zeroOS.app/Contents/Info.plist', 'ZER0.app/Contents/Info.plist', 'release-inventory.json'):
            members['Contents/Resources/Installer/payload/'+path] = b'fixture'
        (self.installer/'payload/releases/fixture').mkdir(parents=True)
        for name, raw in members.items():
            dest = self.outer/name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(raw)
            if '/MacOS/' in name:
                dest.chmod(0o755)
        import installer_image_build_inventory as image_inventory
        self.image_inventory = image_inventory
        self.pins = self.approved_fixture()
        self.out = self.root/'fixture.unsigned-test.dmg'
        clean = patch.object(image_inventory, '_observable', return_value=(False, []))
        clean.start()
        self.addCleanup(clean.stop)
        attachments = patch.object(self.build, '_private_attachments', return_value={})
        attachments.start()
        self.addCleanup(attachments.stop)

    def approved_fixture(self):
        from rollback_kit import encoded
        data = encoded(inventory(self.stage))
        return self.image_inventory.load_inventory(data, sha256(data).hexdigest())

    def build_test_image(self):
        return self.build.build_unsigned_test_image(self.stage, self.out, inventory=self.pins,
                                                   unsigned_test_build=True)

    def assert_layout_hold(self):
        # Independently approve the changed harmless test rows so the layout guard itself must refuse.
        self.pins = self.approved_fixture()
        with patch.object(self.build, '_image_tool') as run, self.assertRaises((OSError,ValueError)):
            self.build_test_image()
        run.assert_not_called()
        self.assertFalse(self.out.exists())

    def test_carrier_requires_a_codeless_contents_folder(self):
        (self.installer/'Update Authentication.bundle/Contents/MacOS').mkdir()
        self.assert_layout_hold()

    def test_empty_releases_is_refused(self):
        (self.installer/'payload/releases/fixture').rmdir()
        self.assert_layout_hold()

    def test_required_executable_roles_must_be_regular_files(self):
        for binary in (self.outer/'Contents/MacOS/zeroos-installer',
                       self.installer/'payload/ZeroOSInstaller.app/Contents/MacOS/installer-entry'):
            with self.subTest(binary=binary.name):
                public = binary.with_name('public')
                binary.rename(public)
                binary.symlink_to('public')
                self.assert_layout_hold()
                binary.unlink()
                public.rename(binary)

    def test_required_executable_roles_must_have_execute_permission(self):
        for binary in (self.outer/'Contents/MacOS/zeroos-installer',
                       self.installer/'payload/ZeroOSInstaller.app/Contents/MacOS/installer-entry'):
            with self.subTest(binary=binary.name):
                binary.chmod(0o644)
                self.assert_layout_hold()
                binary.chmod(0o755)

    def test_required_inventory_and_both_app_plists_must_be_present(self):
        for name in ('release-inventory.json','zeroOS.app/Contents/Info.plist','ZER0.app/Contents/Info.plist'):
            with self.subTest(name=name):
                member = self.installer/'payload'/name
                raw = member.read_bytes()
                member.unlink()
                self.assert_layout_hold()
                member.write_bytes(raw)

    def test_build_verifies_the_new_compressed_image_before_returning_its_digest(self):
        calls = []
        def hdiutil(*args, work):
            calls.append(args[0])
            self.assertFalse(self.out.exists())
            if args[0] == 'create':
                self.assertEqual(args[args.index('-srcfolder')+1], str(work/'stage'))
                self.assertEqual(inventory(work/'stage'), inventory(self.stage))
                self.assertEqual(args[args.index('-format')+1], 'UDRW')
                self.assertEqual(args[args.index('-fs')+1], 'APFS')
                Path(args[-1]).write_bytes(b'public fixture image')
            if args[0] == 'convert':
                self.assertEqual(args[2:5], ('-format', 'UDZO', '-o'))
                Path(args[-1]).write_bytes(Path(args[1]).read_bytes())
            if args[0] == 'imageinfo':
                return plistlib.dumps({'Format':'UDZO'})
            return b''
        with patch.object(self.build, '_image_tool', side_effect=hdiutil), \
                patch.object(self.image_inventory, 'verify_mounted_image', return_value=1) as mounted:
            self.assertEqual(self.build_test_image(), sha256(b'public fixture image').hexdigest())
        mounted.assert_called_once()
        self.assertEqual(calls, ['create', 'convert', 'imageinfo'])
        self.assertEqual(self.out.read_bytes(), b'public fixture image')

    def test_existing_destination_or_extra_top_level_member_is_preserved(self):
        with patch.object(self.build, '_image_tool') as run:
            self.out.write_bytes(b'older image')
            with self.assertRaises((ValueError, FileExistsError)):
                self.build_test_image()
            self.assertEqual(self.out.read_bytes(), b'older image')
            self.out.unlink()
            neighbor = self.stage/'unrelated.txt'
            neighbor.write_bytes(b'keep')
            with self.assertRaises(ValueError):
                self.build_test_image()
            run.assert_not_called()
            self.assertFalse(self.out.exists())
            self.assertEqual(neighbor.read_bytes(), b'keep')

    def test_missing_issuer_or_mismatched_carrier_stops_before_image_creation(self):
        issuer = self.installer/'payload/ZeroOSInstaller.app/Contents/MacOS/installer-entry'
        manifest = self.installer/'payload/installation-package.json'
        with patch.object(self.build, '_image_tool') as run:
            manifest.write_bytes(b'changed supplied fixture')
            self.pins = self.approved_fixture()
            with self.assertRaises(ValueError):
                self.build_test_image()
            manifest.write_bytes(b'{"fixture":true}\n')
            issuer.unlink()
            with self.assertRaises((OSError,ValueError)):
                self.build_test_image()
            run.assert_not_called()
            self.assertFalse(self.out.exists())

    def test_platform_verification_failure_leaves_no_image(self):
        def hdiutil(*args, work):
            if args[0] == 'create':
                Path(args[-1]).write_bytes(b'incomplete fixture')
                return b''
            if args[0] == 'convert':
                Path(args[-1]).write_bytes(Path(args[1]).read_bytes())
                return b''
            self.assertEqual(args[0], 'imageinfo')
            return plistlib.dumps({'Format':'UDZO'})
        with patch.object(self.build, '_image_tool', side_effect=hdiutil), \
                patch.object(self.image_inventory, 'verify_mounted_image', side_effect=ValueError('fixture checksum failure')), \
                self.assertRaisesRegex(ValueError, 'checksum'):
            self.build_test_image()
        self.assertEqual(sorted(self.root.iterdir()), [self.stage])


if __name__ == '__main__':
    unittest.main()
