"""Public-only build-controller tests. No real signing or Keychain operation occurs."""
from contextlib import ExitStack, contextmanager
from dataclasses import replace
from hashlib import sha256
from pathlib import Path
import copy
import json
import os
import pickle
import shlex
import shutil
import runpy
import tempfile
import unittest
from unittest.mock import patch

import installer_s4_controller as controller
import installer_s4_emitter as emitter
import installer_official_package_build as package
from installer_public_signing import public_signing_line
from installer_issuer_runtime import ISSUER_ID
from installer_signing_trust import parse_build_version

ROOT = Path(__file__).resolve().parents[1]
def digest(raw): return sha256(raw).hexdigest()


class BuildTests(unittest.TestCase):
    def setUp(self):
        stack=ExitStack()
        self.addCleanup(stack.close)
        self.stack=stack
        self.temp=Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        os.chmod(self.temp,0o700)
        self.viewer=self.temp/'ZER0.app'
        (self.viewer/'Contents/Helpers').mkdir(parents=True)
        self.expected=public_signing_line({'schema':2,'kind':'developer-id','team':'FIXTUREABC',
          'identifiers':{'helper':emitter.HELPER,'ZER0.app':emitter.PEER,'zeroOS.app':'local.zeroos.controller',
             'issuer':ISSUER_ID,'carrier':'local.zeroos.update-delivery','outer':'local.zeroos.installer.delivery'},
          'entitlementProfile':'a'*64})
        self.attempt='00000000-0000-4000-8000-000000000001'
        self.checkpoint={'gitBase':'1'*40,'p1PackageSHA256':'2'*64,'nativeAdapterPackageSHA256':'3'*64}
        self.plan=self.make_plan()

    def make_plan(self):
        config=emitter.configuration(self.expected.team,'9')
        recipe=list(emitter.RECIPE)
        return {'attempt':self.attempt,'sourceCheckpoint':self.checkpoint.copy(),
          'sources':[{'path':p,'sha256':digest((ROOT/p).read_bytes())} for p in emitter.SOURCES],
          'compilerIdentity':'fixture compiler','compilerExecutableSHA256':'1'*64,
          'linkerIdentity':'fixture linker','linkerExecutableSHA256':'2'*64,
          'sdkBuild':'fixture SDK','sdkIdentitySHA256':'3'*64,'developerRoot':'/fixture/Developer',
          'childEnvironment':dict(emitter.ENVIRONMENT),'recipe':recipe,'recipeSHA256':digest(emitter.encoded(recipe)),
          'target':'arm64-apple-macos13.0','deploymentTarget':'13.0','helperGeneration':4,
          'minimumPeerBuild':9,'generatedConfiguration':config,'generatedConfigurationSHA256':digest(config.encode()),
          'helperIdentifier':emitter.HELPER,'peerIdentifier':emitter.PEER,'team':self.expected.team}

    def open(self, plan=None, build='9', trusted_hash=None):
        return controller.S4Controller.begin(self.plan if plan is None else plan, source_root=ROOT,
             viewer=self.viewer, signing=self.expected, source_checkpoint=self.checkpoint,
             attempt=self.attempt, viewer_build=build,
             signing_certificate_sha1='a'*40, approved_plan_sha256=trusted_hash or digest(emitter.encoded(self.plan if plan is None else plan)))

    def test_closed_inputs_and_fixed_targets(self):
        for key in self.plan:
            with self.subTest(key=key):
                row=dict(self.plan); del row[key]
                with self.assertRaises(ValueError):self.open(row)
        for floor in (True,9.0,'9','09',0,1000000000):
            with self.subTest(floor=floor),self.assertRaises(ValueError):self.open(dict(self.plan,minimumPeerBuild=floor))
        with self.assertRaises(ValueError):self.open(build='8')
        for build in ('9','10'):
            with self.open(build=build):pass

    def test_wrong_entry_and_receipt_input_refuse(self):
        for path in ('native/zer0-key-helper/main.swift','native/zer0-key-helper/tests/KeyHelperV4MemoryTests.swift'):
            row=copy.deepcopy(self.plan);row['sources'][-1]={'path':path,'sha256':digest((ROOT/path).read_bytes())}
            with self.subTest(path=path),self.assertRaises(ValueError):self.open(row)
        for value in (self.plan,emitter.encoded(self.plan),None):
            with self.assertRaisesRegex(ValueError,'unavailable'): package._s4_inputs(value,self.viewer,self.expected)

    def test_only_live_stage_custody_and_no_copy_or_journal_import(self):
        (self.temp/'prior-journal.json').write_text(json.dumps(self.plan))
        with self.open() as live:
            for copier in (copy.copy,copy.deepcopy,pickle.dumps,lambda value:value.__getstate__()):
                with self.subTest(copier=copier),self.assertRaises(TypeError):copier(live)
            with self.assertRaises(ValueError):live.result_for(live,self.viewer,self.expected,self.attempt)
            with self.assertRaises(ValueError):self.open()
        with self.open() as new:
            with self.assertRaises(ValueError):new.result_for(live,self.viewer,self.expected,self.attempt)

    def image(self, salt, flags):
        shape=runpy.run_path(str(ROOT/'scripts/installer-s4-continuity.test.py'))['public_image']
        sign=runpy.run_path(str(ROOT/'scripts/key-helper-pin.test.py'))['synthetic_helper']
        # The repository's synthetic CodeDirectory + the C4 fixture's real load-command layout.
        blob=sign(salt=salt,flags=flags)[64:]
        raw,_=shape(len(blob))
        return raw[:-len(blob)]+blob

    def fake_platform(self):
        before=self.image(b'compiler',0x20002)
        after=self.image(b'developer-id-shape',0x10000)
        def compile_fixture(work, plan):
            for row in plan['sources']:self.assertEqual(digest((work/row['path']).read_bytes()),row['sha256'])
            self.assertEqual((work/'generated/ReleaseConfiguration.swift').read_text(),plan['generatedConfiguration'])
            output=work/'zer0-key-helper'
            output.write_bytes(before);output.chmod(0o700)
        def sign_fixture(work, plan, line, selector):
            self.assertEqual(line,self.expected)
            self.assertEqual(selector,'a'*40)
            output=work/'zer0-key-helper'
            self.assertEqual(output.read_bytes(),before);output.write_bytes(after)
        build=self.stack.enter_context(patch.object(emitter,'compile_output',side_effect=compile_fixture))
        signer=self.stack.enter_context(patch.object(emitter,'sign_output',side_effect=sign_fixture))
        from installer_official_helper_pin import HelperSignature
        cdhash=emitter.key_helper_pin.code_signature(after)['cdhash']
        observed=self.stack.enter_context(patch.object(emitter.helper,'observe_signature',
            return_value=HelperSignature(b'fixture requirement',True,digest(after),cdhash)))
        self.stack.enter_context(patch.object(emitter.helper,'compiled_helper_requirement',return_value=b'fixture requirement'))
        return build,signer,observed,after

    def test_release_stage_builds_and_measures_component(self):
        (self.viewer/'Contents/Resources').mkdir()
        build,signer,observe,after=self.fake_platform()
        options=dict(source_root=ROOT,viewer=self.viewer,signing=self.expected,
                     source_checkpoint=self.checkpoint,attempt=self.attempt,viewer_build='9',
                     approved_plan_sha256=digest(emitter.encoded(self.plan)),signing_certificate_sha1='a'*40)
        with self.assertRaises(ValueError):
            package.build_signed_component(self.plan,**{**options,'approved_plan_sha256':'0'*64})
        signer.assert_not_called()
        lock = self.viewer/'Contents/Resources/zeroos-key-helper-component.json'
        lock.write_bytes(b'existing lock')
        with self.assertRaises(ValueError):
            package.build_signed_component(self.plan, **options)
        self.assertEqual(lock.read_bytes(), b'existing lock')
        signer.assert_not_called()
        lock.unlink()
        value=package.build_signed_component(self.plan,**options)
        self.assertEqual(value['sha256'],digest(after))
        self.assertEqual(value['componentLockSHA256'],digest((self.viewer/'Contents/Resources/zeroos-key-helper-component.json').read_bytes()))
        build.assert_called_once();signer.assert_called_once()
        self.assertGreaterEqual(observe.call_count,2)

    def test_synthetic_compile_sign_and_bounded_live_handoff(self):
        build,signer,observed,after=self.fake_platform()
        (self.temp/'untrusted-journal.json').write_text(json.dumps(self.plan))
        with self.open() as live:
            live.compile();live.sign()
            build.assert_called_once();signer.assert_called_once();observed.assert_called_once()
            self.assertEqual((self.viewer/'Contents/Helpers/zer0-key-helper').read_bytes(),after)
            self.assertEqual(live.result_for(live,self.viewer,self.expected,self.attempt),(4,9,digest(after)))
            for other,viewer,attempt in [(object(),self.viewer,self.attempt),(live,self.temp/'elsewhere',self.attempt),
                                        (live,self.viewer,'00000000-0000-4000-8000-000000000002')]:
                with self.subTest(viewer=viewer),self.assertRaises(ValueError):
                    live.result_for(other,viewer,self.expected,attempt)
            with self.assertRaisesRegex(ValueError,'unavailable'):package._s4_inputs(live,self.viewer,self.expected)
        with self.assertRaises(ValueError):live.result_for(live,self.viewer,self.expected,self.attempt)

    def test_changed_presign_leaf_never_reaches_signer(self):
        _,signer,_,_=self.fake_platform()
        with self.open() as live:
            live.compile()
            candidate=next(self.temp.glob('.s4-helper-*/zer0-key-helper'))
            raw=bytearray(candidate.read_bytes());raw[640]^=1;candidate.write_bytes(raw)
            with self.assertRaises(ValueError):live.sign()
            signer.assert_not_called()
        self.assertEqual(list((self.viewer/'Contents/Helpers').iterdir()),[])

    def test_refused_native_signature_cannot_publish(self):
        _,_,observed,_=self.fake_platform()
        observed.return_value=emitter.helper.HelperSignature(b'other',False,'0'*64,'0'*40)
        with self.open() as live:
            live.compile()
            with self.assertRaises(ValueError):live.sign()
        self.assertEqual(list((self.viewer/'Contents/Helpers').iterdir()),[])

    def test_native_cdhash_must_match_signed_fixture(self):
        _, signer, observed, final = self.fake_platform()
        actual = observed.return_value
        self.assertEqual(actual.sha256, digest(final))
        self.assertNotEqual(actual.cdhash, 'f'*40)
        observed.return_value = replace(actual, cdhash='f'*40)
        with self.open() as live:
            live.compile()
            with self.assertRaises(ValueError):
                live.sign()
            signer.assert_called_once()
            observed.assert_called_once()
        self.assertEqual(list((self.viewer/'Contents/Helpers').iterdir()), [])

    def test_controller_checks_postsign_code_before_publication(self):
        _, signer, observed, final = self.fake_platform()
        shape = runpy.run_path(str(ROOT/'scripts/installer-s4-continuity.test.py'))['public_image']
        _, offsets = shape()
        different = bytearray(final)
        different[offsets['code']] ^= 1
        # The synthetic signature observation describes the signer's entire output.
        # Only the independent post-sign continuity check rejects this different text.
        observed.return_value = replace(observed.return_value, sha256=digest(different))
        def sign_fixture(work, plan, line, selector):
            (work/'zer0-key-helper').write_bytes(different)
        signer.side_effect = sign_fixture
        with self.open() as live:
            live.compile()
            with self.assertRaises(ValueError):
                live.sign()
            signer.assert_called_once()
            observed.assert_not_called()
        self.assertEqual(list((self.viewer/'Contents/Helpers').iterdir()), [])

    def test_stage_requires_empty_helpers(self):
        reserved = self.viewer/'Contents/Helpers/fixture.txt'
        reserved.write_bytes(b'previous fixture')
        with self.assertRaises(ValueError):
            with self.open():
                pass
        self.assertEqual(reserved.read_bytes(), b'previous fixture')
        self.assertEqual(list(self.temp.glob('.s4-helper-*')), [])

    def test_controller_stays_in_originating_process(self):
        self.fake_platform()
        with self.open() as live:
            live.compile()
            live.sign()
            result = live.result_for(live, self.viewer, self.expected, self.attempt)
            with patch.object(controller.os, 'getpid', return_value=os.getpid()+1):
                with self.assertRaises(ValueError):
                    live.result_for(live, self.viewer, self.expected, self.attempt)
            self.assertEqual(live.result_for(live, self.viewer, self.expected, self.attempt), result)

    def test_changed_source_digest_refuses_before_compile(self):
        row=copy.deepcopy(self.plan);row['sources'][1]['sha256']='f'*64
        with self.open(row) as live,patch.object(emitter,'compile_output') as run:
            with self.assertRaises(ValueError):live.compile()
            run.assert_not_called()

    def test_independent_plan_pin_and_decoy_floor(self):
        row=copy.deepcopy(self.plan);row['minimumPeerBuild']=8
        row['generatedConfiguration']=emitter.configuration(self.expected.team,'8')
        row['generatedConfigurationSHA256']=digest(row['generatedConfiguration'].encode())
        with self.assertRaises(ValueError):self.open(row,trusted_hash=digest(emitter.encoded(self.plan)))
        del row['minimumPeerBuild']
        (self.temp/'nearby.json').write_text('{"minimumPeerBuild":8}')
        with patch.dict(os.environ,ZEROOS_MINIMUM_PEER_BUILD='8'),self.assertRaises(ValueError):self.open(row)

    @contextmanager
    def tool_fixture(self, *, link_arguments=(), selected_linker='ld', after_compile=None):
        """A nonexecuting tool responder. Source, tools and SDK files are measured by the real emitter."""
        base = Path(tempfile.mkdtemp(dir=self.temp))
        work = base/'work'
        work.mkdir()
        developer = base/'Developer'
        sdk = developer/'SDK'
        sdk.mkdir(parents=True)
        (sdk/'SDKSettings.json').write_bytes(b'fixture settings')
        compiler, linker, clang = (developer/name for name in ('swiftc', 'ld', 'clang'))
        compiler.write_bytes(b'fixture compiler')
        linker.write_bytes(b'fixture linker')
        clang.write_bytes(b'fixture clang')
        (developer/'other-ld').write_bytes(b'fixture alternative linker')
        plan = dict(self.plan, developerRoot=str(developer), sdkIdentitySHA256=emitter.inventory_digest(emitter.inventory(sdk)),
                    compilerExecutableSHA256=digest(compiler.read_bytes()), linkerExecutableSHA256=digest(linker.read_bytes()),
                    linkerIdentity=emitter.linker_identity('fixture linker', clang))
        replies = {('--show-sdk-path',): str(sdk), ('--show-sdk-build-version',): plan['sdkBuild'],
                   ('--find','swiftc'): str(compiler), ('--find','ld'): str(linker), ('--find','clang'): str(clang),
                   ('swiftc','--version'): plan['compilerIdentity'], ('ld','-version_details'): 'fixture linker'}
        emitter.staged_sources(ROOT, work, plan)
        calls = []

        def execute(argv, cwd, env, *, capture=False):
            self.assertEqual(cwd, work)
            self.assertEqual(set(env), set(emitter.ENVIRONMENT))
            self.assertEqual((env['HOME'], env['TMPDIR'], env['DEVELOPER_DIR']),
                             (str(work/'home'), str(work/'tmp'), str(developer)))
            if '-driver-print-jobs' in argv:
                return shlex.join([str(compiler), '-frontend', 'fixture'])+'\n'+shlex.join(
                    [str(clang), *link_arguments, '-o', str(work/'zer0-key-helper')])
            if '-print-prog-name=ld' in argv:
                return str(developer/selected_linker)
            if capture:
                return replies[tuple(argv[3:])]
            calls.append(argv)
            if after_compile is not None:
                after_compile(work, plan)

        with patch.object(emitter, '_run', side_effect=execute):
            yield work, plan, calls

    def test_compiler_checks_exact_identity_recipe_and_closes_child_environment(self):
        with self.tool_fixture() as (work, plan, calls):
            emitter.compile_output(work, plan)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][:7], list(emitter.RECIPE[:7]))
        self.assertEqual([x for x in calls[0] if x.startswith('native/')], list(emitter.SOURCES))
        self.assertEqual(calls[0][-2:], ['-o', str(work/'zer0-key-helper')])

    def assert_wrong_pin_stops_compile(self, field):
        with self.tool_fixture() as (work, plan, calls):
            wrong = digest(b'independently observed different fixture input')
            self.assertNotEqual(wrong, plan[field])
            with self.assertRaises(ValueError):
                emitter.compile_output(work, dict(plan, **{field: wrong}))
            self.assertEqual(calls, [])

    def test_wrong_linker_digest(self):
        self.assert_wrong_pin_stops_compile('linkerExecutableSHA256')

    def test_wrong_compiler_digest(self):
        self.assert_wrong_pin_stops_compile('compilerExecutableSHA256')

    def test_wrong_sdk_digest(self):
        self.assert_wrong_pin_stops_compile('sdkIdentitySHA256')

    def test_source_is_measured_after_compile(self):
        def changed_source(work, plan):
            (work/plan['sources'][1]['path']).write_bytes(b'// different fixture source after compile\n')
        with self.tool_fixture(after_compile=changed_source) as (work, plan, calls):
            with self.assertRaises(ValueError):
                emitter.compile_output(work, plan)
            self.assertEqual(len(calls), 1)

    def test_tool_is_reobserved_after_compile(self):
        def changed_linker(work, plan):
            (Path(plan['developerRoot'])/'ld').write_bytes(b'different fixture linker after compile')
        with self.tool_fixture(after_compile=changed_linker) as (work, plan, calls):
            with self.assertRaises(ValueError):
                emitter.compile_output(work, plan)
            self.assertEqual(len(calls), 1)

    def test_link_job_rejects_overrides(self):
        for option in ('-fuse-ld=fixture', '--ld-path=fixture', '-ld_path', '-Bfixture', '@fixture'):
            with self.subTest(option=option), self.tool_fixture(link_arguments=[option]) as (work, plan, calls):
                with self.assertRaises(ValueError):
                    emitter.compile_output(work, plan)
                self.assertEqual(calls, [])

    def test_linker_selection_matches_the_plan(self):
        with self.tool_fixture(selected_linker='other-ld') as (work, plan, calls):
            with self.assertRaises(ValueError):
                emitter.compile_output(work, plan)
            self.assertEqual(calls, [])

    def test_each_source_digest_and_wrong_but_consistent_recipe_refuse(self):
        for index in range(len(emitter.SOURCES)):
            row=copy.deepcopy(self.plan)
            del row['sources'][index]['sha256']
            with self.subTest(path=emitter.SOURCES[index]),self.assertRaises(ValueError):self.open(row)
        row=copy.deepcopy(self.plan)
        row['sources'][1]=dict(row['sources'][0])
        with self.assertRaises(ValueError):self.open(row)
        for alternate in ('native/zer0-key-helper/main.swift','native/zer0-key-helper/tests/KeyHelperV4MemoryTests.swift'):
            row=copy.deepcopy(self.plan)
            replacements=[alternate] if '/tests/' in alternate else ['native/zer0-key-helper/KeyHelperPeer.swift',alternate]
            row['sources'][-1:]=[{'path':k,'sha256':digest((ROOT/k).read_bytes())} for k in replacements]
            position=row['recipe'].index(emitter.SOURCES[-1])
            row['recipe'][position:position+1]=replacements
            row['recipeSHA256']=digest(emitter.encoded(row['recipe']))
            with self.subTest(entry=alternate),self.assertRaises(ValueError):self.open(row)
        wrong=copy.deepcopy(self.plan);wrong['childEnvironment']['MODEL_FLOOR']='9'
        with self.assertRaises(ValueError):self.open(wrong)

    def test_replaced_same_content_presign_file_refuses_and_failed_attempt_stays_closed(self):
        _,signer,_,_=self.fake_platform()
        with self.open() as live:
            live.compile()
            candidate=next(self.temp.glob('.s4-helper-*/zer0-key-helper'))
            other=candidate.with_name('another-output')
            shutil.copyfile(candidate,other);other.chmod(0o700);other.replace(candidate)
            with self.assertRaises(ValueError):live.sign()
            signer.assert_not_called()
            with self.assertRaises(ValueError):live.result_for(live,self.viewer,self.expected,self.attempt)
        with self.open() as fresh:
            with self.assertRaises(ValueError):fresh.result_for(live,self.viewer,self.expected,self.attempt)

    def test_official_sign_argv_uses_the_admitted_role_without_invoking_a_signer(self):
        with patch.object(emitter,'_run') as command:
            with self.assertRaises(ValueError):emitter.sign_output(self.temp,self.plan,self.expected,'-')
            command.assert_not_called()
            emitter.sign_output(self.temp,self.plan,self.expected,'a'*40)
        argv, directory, env=command.call_args.args
        self.assertEqual(directory,self.temp)
        self.assertEqual(argv,['/usr/bin/codesign','--force','--sign','a'*40,'--timestamp','--options','runtime',
            '--identifier',emitter.HELPER,'--requirements','=designated => '+emitter.official_requirement(self.expected,'helper'),
            str(self.temp/'zer0-key-helper')])
        self.assertEqual(set(env),set(emitter.ENVIRONMENT))

    def test_packager_selection_and_both_inventories_share_the_runtime_policy(self):
        import desktop_release
        from installer_public_signing import require_runtime_members
        from release_profile_mint import product_hashes

        rules = runpy.run_path(str(ROOT/'scripts/reports-out-of-build.test.py'))
        build_files = {'scripts/installer_official_package_build.py', 'scripts/installer_s4_controller.py',
                       'scripts/installer_s4_emitter.py', 'scripts/installer_s4_continuity.py'}
        neighbors = {'scripts/installer_official_package.py', 'scripts/installer_runtime_members.py',
                     'scripts/installer_s4_emitter_notes.py'}
        fixture = rules['Assembly']()
        self.addCleanup(fixture.doCleanups)
        fixture.create_tracked_source(rules['PRODUCT'] + rules['PACKAGING'] + sorted(build_files | neighbors))
        self.assertTrue((build_files | neighbors) <= fixture.tracked)
        minted = product_hashes(fixture.source, fixture.commit)
        profile = fixture.profile(minted)
        destination, binding = fixture.assemble(profile)
        inventory = desktop_release.write_release_inventory(destination, fixture.base/'pair/release-inventory.json')
        shipped = {row['path'] for row in inventory['files']}
        require_runtime_members(shipped)
        for members in (shipped, binding['sourceHashes'], minted, binding['productSourceHashes']):
            with self.subTest(count=len(members)):
                self.assertTrue(build_files.isdisjoint(members))
                self.assertTrue(neighbors <= set(members))

    def test_release_tooling_and_test_inputs_never_reach_assembled_runtime(self):
        import desktop_release
        from installer_public_signing import require_runtime_members
        from release_profile_mint import product_hashes

        rules = runpy.run_path(str(ROOT/'scripts/reports-out-of-build.test.py'))
        build_files = {
            'scripts/installer_image_privacy.py', 'scripts/installer_release_members.py',
            'scripts/installer_signing_inventory.py', 'scripts/installer_privacy_census.py',
            'scripts/installer_release_publication.py', 'scripts/installer_public_provenance.py',
            'scripts/installer_image_build_inventory.py', 'scripts/installer_release_image.py',
            'scripts/installer-image-privacy.test.py', 'scripts/repository-privacy-fixtures.json',
            'scripts/installer_maintenance_fault_fixture.py', 'test/fixtures/sample.txt',
            'server/sample_test.py', 'native/zeroos/tests/SampleTests.swift',
            'native/p3-sidecar/codec_test.go', 'server/sample.spec.ts',
            'server/demo.fixture.ts', 'client/alphaTestUtils.ts', 'server/testSupport/alpha.ts',
            'client/__tests__/screen.ts', 'server/demoWorkerFixture.ts', 'scripts/identity-preview/server.ts',
            'scripts/installer_issuer_freeze.py', 'scripts/x10-2-launcher-readiness.py',
            'scripts/qs-semantic-recall.ts', 'scripts/r09-3-boundaries.ts', 'native/zer0/build-dev.py',
            'native/zer0/build-release.py', 'native/zeroos/build-paired.py',
            'scripts/installer_owner_qualification_entry.py', 'scripts/installer_component_rehearsal.py',
        }
        product_files = {
            'scripts/installer_release_payloads.py', 'scripts/installer_fixture_scope.py',
            'scripts/installer-fixture-scope.mjs', 'scripts/installer_official_package.py',
            'scripts/installer_release_description.py', 'server/modelTesterFixtures.ts',
            'server/codingBenchmark/runFixture.ts', 'native/zeroos/ComponentFixtureScope.swift',
            'server/identityRemoteStore.ts', 'src/latest.ts', 'docs/third-party/package/LICENSE',
        }
        fixture = rules['Assembly']()
        self.addCleanup(fixture.doCleanups)
        fixture.create_tracked_source(rules['PRODUCT'] + rules['PACKAGING'] + sorted(build_files | product_files))
        minted = product_hashes(fixture.source, fixture.commit)
        destination, binding = fixture.assemble(fixture.profile(minted))
        proof = desktop_release.write_release_inventory(destination, fixture.base/'pair/release-inventory.json')
        shipped = {row['path'] for row in proof['files']}
        require_runtime_members(shipped)
        for group in (shipped, minted, binding['sourceHashes'], binding['productSourceHashes']):
            self.assertEqual(build_files.intersection(group), set())
            self.assertTrue(product_files.issubset(group))
        for name in build_files:
            self.assertFalse((destination/name).exists())

    def test_top_level_server_worker_is_absent_from_the_assembled_product(self):
        from release_profile_mint import product_hashes

        worker = 'server/codingCallerSettlement.worker.ts'
        product = 'server/webauthn.ts'
        rules = runpy.run_path(str(ROOT/'scripts/reports-out-of-build.test.py'))
        fixture = rules['Assembly']()
        self.addCleanup(fixture.doCleanups)
        fixture.create_tracked_source(rules['PRODUCT'] + rules['PACKAGING'] + [worker, product])
        minted = product_hashes(fixture.source, fixture.commit)
        destination, binding = fixture.assemble(fixture.profile(minted))
        for paths in (minted, binding['sourceHashes']):
            self.assertIn(product, paths)
            self.assertNotIn(worker, paths)
        self.assertTrue((destination/product).is_file())
        self.assertFalse((destination/worker).exists())

    def test_clean_install_runtime_omits_assembly_and_qualification_tools(self):
        import desktop_release
        from release_profile_mint import product_hashes

        modules = ('installer_runtime_assembly', 'component_update_worker', 'installer_k1_custody',
                   'installer_maintenance_gate', 'installer_lock_custody', 'installer_runtime_reuse',
                   'installer_69203_start_copy', 'preflight-hidden-accounts')
        excluded = {'scripts/' + name + '.py' for name in modules}
        required = {'scripts/installer_unified_entry.py', 'scripts/installer_official_actions.py',
                    'scripts/installer_missing_apps_writer.py', 'scripts/installer_fresh.py'}
        rules = runpy.run_path(str(ROOT/'scripts/reports-out-of-build.test.py'))
        fixture = rules['Assembly']()
        self.addCleanup(fixture.doCleanups)
        fixture.create_tracked_source(rules['PRODUCT'] + rules['PACKAGING'] + sorted(excluded | required))
        minted = product_hashes(fixture.source, fixture.commit)
        destination, binding = fixture.assemble(fixture.profile(minted))
        inventory = desktop_release.write_release_inventory(destination, fixture.base/'pair/release-inventory.json')
        for label, paths in (('product inventory', minted), ('source hashes', binding['sourceHashes']),
                             ('bound product inventory', binding['productSourceHashes']),
                             ('runtime inventory', {row['path'] for row in inventory['files']}),
                             ('physical copy', {p for p in excluded | required if (destination/p).is_file()})):
            with self.subTest(label=label):
                self.assertEqual(excluded.intersection(paths), set())
                self.assertTrue(required.issubset(paths))

    def test_clean_install_build_only_modules_are_refused_in_issuer_and_bytecode(self):
        from installer_public_signing import SigningTrustError, require_runtime_members

        for name in ('installer_runtime_assembly', 'component_update_worker', 'installer_k1_custody',
                     'installer_maintenance_gate', 'installer_lock_custody', 'installer_runtime_reuse',
                     'installer_69203_start_copy', 'preflight-hidden-accounts'):
            for entry in (name, f'scripts/__pycache__/{name}.cpython-39.pyc'):
                with self.subTest(entry=entry), self.assertRaises(SigningTrustError):
                    require_runtime_members([entry])
        require_runtime_members(['installer_unified_entry', 'installer_official_actions',
                                 'installer_missing_apps_writer', 'installer_fresh'])

    def test_incoming_inventory_refuses_release_only_names_and_keeps_runtime_apis(self):
        from installer_public_signing import SigningTrustError, require_runtime_members

        # Names only. No scanner source, external authority, or app secrets are fixtures.
        for name in ('installer_release_document', 'scripts/__pycache__/installer_release_document.cpython-39.pyc',
                     'installer_release_terms', 'scripts/installer-signing-trust.test.py',
                     'client/Sample.TeSt.ts', 'server/__fixtures__/data.json', 'server/codingHarness/harness.ts',
                     'Contents/Resources/native/zeroos/build-paired.py',
                     'runtime/lib/python3.9/idlelib/idle_test/test_window.py',
                     'node_modules/example/tests/helper.mjs'):
            with self.subTest(name=name), self.assertRaises(SigningTrustError):
                require_runtime_members([name])
        require_runtime_members(['installer_signing_trust', 'scripts/installer_fixture_scope.py',
                                 'runtime/lib/python3.9/doctest.py'])

    def test_mixed_case_build_module_is_excluded_from_release_members(self):
        import desktop_release
        from installer_public_signing import SigningTrustError, require_runtime_members

        build_module = 'scripts/Installer_S4_Emitter.py'
        neighbor = 'scripts/Installer_S4_Emitter_Notes.py'
        for excluded in (desktop_release.excluded_from_runtime, desktop_release.excluded_from_product_inventory):
            self.assertTrue(excluded(build_module))
            self.assertFalse(excluded(neighbor))
        with self.assertRaises(SigningTrustError):
            require_runtime_members([neighbor, build_module])
        require_runtime_members([neighbor])

    def test_build_modules_refused_in_frozen_issuer_and_signed_runtime_inventory(self):
        import desktop_release
        import installer_official_package as reader
        from rollback_kit import inventory
        builder=runpy.run_path(str(ROOT/'scripts/installer-entry-build.py'))
        for name in ('installer_s4_emitter','installer_s4_controller','installer_s4_continuity'):
            with self.subTest(name=name):
                sandbox=self.temp/name
                scripts=sandbox/'scripts';scripts.mkdir(parents=True)
                (scripts/'installer_unified_entry.py').write_text('import '+name)
                (scripts/(name+'.py')).write_text('# public fixture')
                with self.assertRaisesRegex(ValueError,'Release build tools are not runtime members'):
                    builder['_payload'](sandbox,qualification=False,unified_official=True)
                runtime=sandbox/'releases'/'fixture';runtime.mkdir(parents=True)
                (runtime/(name+'.py')).write_text('# public data')
                raw=desktop_release.release_inventory_bytes(inventory(runtime))
                (sandbox/'release-inventory.json').write_bytes(raw)
                with self.assertRaisesRegex(ValueError,'Release build tools are not runtime members'):
                    reader._verify_runtime(sandbox,{'releaseProfile':{'releaseID':'fixture'},'runtimeInventorySha256':digest(raw)})

if __name__=='__main__':unittest.main()
