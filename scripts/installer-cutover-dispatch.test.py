import ast
import base64
import io
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import installer_cutover as cutover
from installer_cutover import CutoverRefusal, DispatchStatus, SignedUpdateRequest, dispatch_signed_update, read_signed_update_request


NAME='aaeeddbb-0123-4567-89ab-aaeeddbbcc33.json'
from installer_issuer_runtime import issuer_entry

OFFER={'cutover':{'issuerCDHash':'1'*40,'issuerSHA256':'2'*64,'issuerProfileSHA256':'6'*64}}


class SignedEntryRequestTests(unittest.TestCase):
    def setUp(self):
        self.incoming = ['/private/tmp/incoming', '1'*64, '2'*64+':'+'3'*40]
        self.previous = [None, '4'*64, '5'*64+':'+'6'*40]
        self.row = {'schema':3, 'action':'update', 'receipt':NAME,
                    'incoming':self.incoming, 'previous':self.previous}

    def frame(self, **changes):
        return io.BytesIO(json.dumps({**self.row, **changes}).encode()+b'\n')

    def test_signed_entry_writes_null_and_round_trips_each_authorized_action(self):
        for read_only, actions in ((False, ('update', 'recover')),
                                   (True, ('recover', 'review-enrolled-history'))):
            for action in actions:
                with self.subTest(read_only=read_only, action=action):
                    request = SignedUpdateRequest(action, NAME,
                                                  (Path(self.incoming[0]), *self.incoming[1:]),
                                                  tuple(self.previous), schema=3)
                    encoded = cutover.signed_update_request_bytes(request)
                    self.assertIn(b'"previous":[null,', encoded)
                    for decoder in (cutover.read_enrolled_update_request, cutover.read_signed_entry_request):
                        self.assertEqual(decoder(io.BytesIO(encoded), read_only=read_only), request)

    def test_native_entry_keeps_the_legacy_codec_and_action_sets(self):
        previous = ['/private/tmp/previous', '4'*64, 'fixture']
        incoming = [self.incoming[0], '1'*64, 'fixture']
        for action in ('update', 'recover', 'review-history'):
            with self.subTest(action=action):
                expected = ('{"schema":2,"action":"'+action+'","receipt":"'+NAME+'",'
                            '"incoming":'+json.dumps(incoming, separators=(',', ':'))+','
                            '"previous":'+json.dumps(previous, separators=(',', ':'))+'}\n').encode()
                original = read_signed_update_request(io.BytesIO(expected), history_review=True)
                self.assertEqual(cutover.signed_update_request_bytes(original), expected)
                self.assertEqual(cutover.read_signed_entry_request(io.BytesIO(expected), read_only=True), original)
                with self.assertRaises(CutoverRefusal):
                    cutover.read_enrolled_update_request(io.BytesIO(expected), read_only=True)
                if action == 'review-history':
                    with self.assertRaises(CutoverRefusal):
                        cutover.read_signed_entry_request(io.BytesIO(expected))

    def test_schema_three_never_uses_legacy_actions_or_entry_points(self):
        for read_only, actions in ((False, ('review-enrolled-history', 'review-history')),
                                   (True, ('update', 'review-history'))):
            for action in actions:
                with self.subTest(read_only=read_only, action=action), self.assertRaises(CutoverRefusal):
                    cutover.read_signed_entry_request(self.frame(action=action), read_only=read_only)
        for history_review in (False, True):
            with self.assertRaises(CutoverRefusal):
                read_signed_update_request(self.frame(), history_review=history_review)
            with self.assertRaises(CutoverRefusal):
                read_signed_update_request(self.frame(schema=2), history_review=history_review)

    def test_schema_three_rejects_bad_path_and_pin_forms_before_dispatch(self):
        for changes in ({'incoming':[None,*self.incoming[1:]]},
                        {'incoming':['incoming',*self.incoming[1:]]},
                        {'incoming':['/tmp/../incoming',*self.incoming[1:]]},
                        {'incoming':['/tmp/nul\0path',*self.incoming[1:]]},
                        {'previous':['/tmp/previous',*self.previous[1:]]},
                        {'previous':['null',*self.previous[1:]]},
                        {'previous':[None,'A'*64,self.previous[2]]},
                        {'incoming':[self.incoming[0],'a'*63,self.incoming[2]]},
                        {'previous':[None,self.previous[1],'fixture']},
                        {'incoming':[*self.incoming[:2], 'A'*64+':'+'3'*40]},
                        {'incoming':[*self.incoming[:2],self.incoming[2],0]},
                        {'receipt':'../'+NAME}, {'schema':3.0}, {'schema':4}, {'extra':None}):
            with self.subTest(changes=changes), self.assertRaises(CutoverRefusal):
                cutover.read_signed_entry_request(self.frame(**changes))

    def test_schema_three_rejects_bad_framing_and_duplicate_keys(self):
        raw = self.frame().getvalue()
        for value in (raw[:-1], raw+b'\n', raw+b'{}', b' '*8192+raw,
                      raw.replace(b'"schema":', b'"schema": 3, "schema":'),
                      raw.replace(b'"previous":', b'"previous": null, "previous":')):
            with self.subTest(size=len(value)), self.assertRaises(CutoverRefusal):
                cutover.read_signed_entry_request(io.BytesIO(value))


    def test_missing_apps_has_a_closed_separate_frame_using_exact_pins(self):
        equal = [None, *self.incoming[1:]]
        for action, previous in (('place-apps', equal), ('update-apps-absent', self.previous)):
            with self.subTest(action=action):
                raw = self.frame(schema=4, action=action, previous=previous).getvalue()
                expected = SignedUpdateRequest(action, NAME, (Path(self.incoming[0]), *self.incoming[1:]),
                                               tuple(previous), schema=4)
                self.assertEqual(cutover.read_missing_apps_entry_request(io.BytesIO(raw)), expected)
                encoded = cutover.missing_apps_request_bytes(expected)
                self.assertEqual(cutover.read_missing_apps_entry_request(io.BytesIO(encoded)), expected)
                for reader in (read_signed_update_request, cutover.read_enrolled_update_request,
                               cutover.read_signed_entry_request):
                    with self.assertRaises(CutoverRefusal):
                        reader(io.BytesIO(encoded))
                with self.assertRaises(CutoverRefusal):
                    cutover.signed_update_request_bytes(expected)

    def test_missing_apps_refuses_wrong_action_version_pins_and_framing(self):
        equal = [None, *self.incoming[1:]]
        refused = (
            self.frame(schema=2, action='place-apps', previous=equal),
            self.frame(action='update-apps-absent'),
            self.frame(schema=4, action='update'),
            self.frame(schema=4, action='recover'),
            self.frame(schema=4, action='place-apps'),
            self.frame(schema=4, action='place-apps', previous=[None, equal[1], self.previous[2]]),
            self.frame(schema=4, action='update-apps-absent', previous=equal),
            self.frame(schema=4, action='update-apps-absent', previous=['/tmp/start', *self.previous[1:]]),
            self.frame(schema=4, action='update-apps-absent', extra=True),
        )
        for stream in refused:
            with self.subTest(raw=stream.getvalue()), self.assertRaises(CutoverRefusal):
                cutover.read_missing_apps_entry_request(stream)
        raw = self.frame(schema=4, action='place-apps', previous=equal).getvalue()
        for bad in (raw[:-1], raw + raw, raw.replace(b'"action":', b'"action":"recover","action":')):
            with self.subTest(raw=bad), self.assertRaises(CutoverRefusal):
                cutover.read_missing_apps_entry_request(io.BytesIO(bad))

    def test_missing_apps_encoder_refuses_to_make_an_invalid_request(self):
        for action, schema, previous in (('place-apps', 4, self.previous), ('update-apps-absent', 3, self.previous),
                                         ('recover', 4, self.previous)):
            request = SignedUpdateRequest(action, NAME, (Path(self.incoming[0]), *self.incoming[1:]),
                                          tuple(previous), schema=schema)
            with self.subTest(action=action, schema=schema), self.assertRaises(CutoverRefusal):
                cutover.missing_apps_request_bytes(request)

    def test_existing_mutating_update_frames_refuse_equal_manifest_pins(self):
        for schema, previous in ((3, [None, *self.incoming[1:]]),
                                 (2, ['/tmp/prior', *self.incoming[1:]])):
            request = SignedUpdateRequest('update', NAME, (Path(self.incoming[0]), *self.incoming[1:]),
                                          (None if schema == 3 else Path(previous[0]), *previous[1:]), schema=schema)
            with self.subTest(schema=schema):
                with self.assertRaises(CutoverRefusal):
                    cutover.read_signed_entry_request(self.frame(schema=schema, previous=previous))
                with self.assertRaises(CutoverRefusal):
                    cutover.signed_update_request_bytes(request)


class DispatchTests(unittest.TestCase):
    def test_wrong_entry_pin_never_starts_the_process(self):
        with tempfile.TemporaryDirectory(prefix='zeroos-cutover-frame-', dir='/private/tmp') as scratch:
            root=Path(scratch)
            incoming=(root/'incoming','3'*64,'fixture')
            previous=(root/'previous','4'*64,'fixture')
            with patch('installed_controller_handoff.verified_issuer',return_value='5'*64), \
                 patch('installer_cutover.subprocess.Popen') as shell:
                with self.assertRaises(CutoverRefusal):
                    dispatch_signed_update(incoming,OFFER,previous,action='update',receipt=NAME)
            shell.assert_not_called()

    def test_request_is_bounded_and_receipt_is_a_single_basename(self):
        with tempfile.TemporaryDirectory(prefix='zeroos-cutover-frame-', dir='/private/tmp') as scratch:
            root=Path(scratch)
            incoming=(root/'incoming','3'*64,'fixture')
            previous=(root/'previous','4'*64,'fixture')
            entry=issuer_entry(incoming[0])
            entry.parent.mkdir(parents=True)
            entry.touch()
            encoded_name = json.dumps(NAME).encode()
            for response,expected in [(json.dumps({'receipt':NAME}).encode()+b'\n',True),
                                      (b'{"receipt":"../other"}\n',False),
                                      (b'{"receipt":'+encoded_name+b'}',False),
                                      (b'{"receipt":null,"receipt":'+encoded_name+b'}\n',False),
                                      (b'',False),(b' '*513,False)]:
                request = []
                class Input(io.BytesIO):
                    def close(self):
                        if not self.closed:
                            request.append(read_signed_update_request(io.BytesIO(self.getvalue())))
                        super().close()
                class Issuer:
                    stdin=Input()
                    stdout=io.BytesIO(response)
                    def poll(self):
                        return None
                    def wait(self, *, timeout):
                        raise subprocess.TimeoutExpired([],timeout)
                def spawn(args, **options):
                    self.assertEqual(args,[str(entry),'--installed-cutover'])
                    self.assertEqual(set(options['env']),{'PATH','LC_ALL'})
                    self.assertIs(options['stderr'],subprocess.DEVNULL)
                    self.assertTrue(options['start_new_session'])
                    self.assertNotIn('timeout',options)
                    return Issuer()
                with (self.subTest(expected=expected),
                      patch('installed_controller_handoff.verified_issuer',return_value='2'*64),
                      patch('installer_cutover.subprocess.Popen',side_effect=spawn)):
                    notice = dispatch_signed_update(incoming,OFFER,previous,action='recover',receipt=NAME)
                    self.assertIs(notice,DispatchStatus.ACKNOWLEDGED if expected else DispatchStatus.UNKNOWN)
                    self.assertEqual(request,[SignedUpdateRequest('recover',NAME,incoming,previous)])

    def test_recovery_refuses_a_valid_cancellation_pipe_before_spawning(self):
        with tempfile.TemporaryDirectory(prefix='zeroos-cutover-frame-', dir='/private/tmp') as scratch:
            root = Path(scratch)
            incoming = (root/'incoming', '3'*64, 'fixture')
            previous = (root/'previous', '4'*64, 'fixture')
            entry = issuer_entry(incoming[0])
            entry.parent.mkdir(parents=True)
            entry.touch()
            read_end, write_end = os.pipe()
            self.addCleanup(os.close, read_end)
            self.addCleanup(os.close, write_end)
            with ((root/'finder-guard').open('xb') as guard,
                  patch('installed_controller_handoff.verified_issuer', return_value='2'*64),
                  patch('installer_cutover.subprocess.Popen', side_effect=OSError) as spawn):
                with self.assertRaises(CutoverRefusal):
                    dispatch_signed_update(incoming, OFFER, previous, action='recover', receipt=NAME,
                                           finder_guard=guard.fileno(), cancel_fd=read_end)
                spawn.assert_not_called()

    def test_slow_issuer_acknowledges_and_stays_alive_after_dispatch(self):
        with tempfile.TemporaryDirectory(prefix='zeroos-cutover-frame-', dir='/private/tmp') as scratch:
            root=Path(scratch)
            incoming=(root/'incoming','3'*64,'fixture')
            previous=(root/'previous','4'*64,'fixture')
            entry=issuer_entry(incoming[0])
            entry.parent.mkdir(parents=True)
            entry.write_text('''#!/usr/bin/python3
import json
from pathlib import Path
import sys
import time
request=json.load(sys.stdin)
root=Path(__file__).parent
time.sleep(.15)
(root/'awake').touch()
print(json.dumps({'receipt':request['receipt']}),flush=True)
deadline=time.monotonic()+2
while not (root/'done').exists() and time.monotonic()<deadline:
    time.sleep(.01)
''')
            entry.chmod(0o700)
            real_spawn=subprocess.Popen
            started=[]
            def spawn(*args, **options):
                started.append(real_spawn(*args,**options))
                return started[0]
            with (patch('installed_controller_handoff.verified_issuer',return_value='2'*64),
                  patch('installer_cutover.subprocess.Popen',side_effect=spawn)):
                try:
                    self.assertIs(dispatch_signed_update(incoming,OFFER,previous,action='update',receipt=NAME),
                                  DispatchStatus.ACKNOWLEDGED)
                    self.assertTrue((entry.parent/'awake').is_file())
                    self.assertIsNone(started[0].poll(),'valid ACK must not wait for the child to exit')
                finally:
                    (entry.parent/'done').touch()
                    for child in started:
                        child.wait(timeout=5)

    def test_bad_or_extra_frame_refuses(self):
        for value in (b'{}',b'{}\n{}\n',b'{}\n',b'X'*8193+b'\n'):
            with self.subTest(size=len(value)), self.assertRaises(CutoverRefusal):
                read_signed_update_request(io.BytesIO(value))

    def test_request_rejects_unknown_action_and_nonbasename_receipt(self):
        offer={'schema':2,'incoming':['/private/tmp/new','1'*64,'fixture'],
               'previous':['/private/tmp/old','2'*64,'fixture'],'action':'update','receipt':NAME}
        for wrong in ({'action':'force'}, {'receipt':'../'+NAME}, {'schema':1}, {'receipt':''}):
            with self.subTest(field=tuple(wrong)), self.assertRaises(CutoverRefusal):
                read_signed_update_request(io.BytesIO(json.dumps({**offer,**wrong}).encode()+b'\n'))
        duplicate = json.dumps(offer).replace('"action":', '"action": null, "action":')
        with self.assertRaises(CutoverRefusal):
            read_signed_update_request(io.BytesIO(duplicate.encode()+b'\n'))


class NativeEntryActionTests(unittest.TestCase):
    def test_exact_native_actions_and_typed_fresh_approval_reasons(self):
        root = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory(prefix='zeroos-entry-actions-fixture-') as name:
            folder = Path(name)
            fixture = folder/'actions.c'
            fixture.write_text(r'''
#include <assert.h>
#include "InstallerEntryActions.h"

int main(void) {
    const char *args[] = {
        "--finder-check", "--finder-install", "--finder-update", "--finder-open", "--finder-finish",
        "--installed-cutover", "--installed-cutover-outcome", "--verify-provisioning-profile",
        "--owner-authority-check", "--review-enrolled-history", "--finder-install-extra", "",
        "--finder-remove",
    };
    const int modes[] = {InstallerEntryLegacyFresh, InstallerEntryLegacyUpdate,
                         InstallerEntryOwnerQualification, InstallerEntryUnifiedOfficial};
    const int allowed[][13] = {
        {1,1,0,0,0,0,0,1,0,0,0,0,0},
        {1,0,1,1,0,1,1,1,0,0,0,0,0},
        {0,0,0,0,0,1,1,1,1,0,0,0,0},
        {1,1,1,1,1,1,1,1,0,0,0,0,1},
    };
    for (size_t mode = 0; mode < sizeof modes / sizeof modes[0]; mode++) {
        assert(!installerEntryAllows(modes[mode], NULL));
        for (size_t arg = 0; arg < sizeof args / sizeof args[0]; arg++)
            assert(installerEntryAllows(modes[mode], args[arg]) == allowed[mode][arg]);
    }
    assert(!installerEntryAllows(0, "--verify-provisioning-profile"));
    assert(!installerEntryAllows(InstallerEntryLegacyFresh | InstallerEntryLegacyUpdate, "--finder-check"));
    assert(!installerEntryAllows(-1, "--finder-finish"));
    assert(!strcmp(installerFreshApprovalReason(InstallerFreshApproveInstall), "Approve the verified zeroOS installation"));
    assert(!strcmp(installerFreshApprovalReason(InstallerFreshApproveFinish), "Approve finishing this zeroOS installation"));
    assert(!installerFreshApprovalReason(0));
    assert(!strcmp(installerFreshApprovalReason(InstallerFreshApproveUpdate), "Approve the verified zeroOS update"));
    assert(InstallerFreshApproveUpdate == 3);
    // Gate 2026-12-07-205-installer-remove §4.5 and §7: approval code 4 is Remove, with one text for both kinds.
    assert(InstallerFreshApproveRemove == 4);
    assert(!strcmp(installerFreshApprovalReason(InstallerFreshApproveRemove),
                   "Approve removing the parts of an earlier zeroOS installation"));
    assert(!installerFreshApprovalReason(5));
    assert(!installerFreshApprovalReason(-1));
}
''')
            target = folder/'actions'
            compiler = subprocess.run(['/usr/bin/xcrun','clang','-std=c11','-Wall','-Werror',
                                       '-I',str(root/'native/zeroos'),str(fixture),'-o',str(target)],
                                      capture_output=True,text=True,timeout=30)
            self.assertEqual(compiler.returncode, 0, compiler.stderr)
            subprocess.run([str(target)],check=True,timeout=5)


    def test_native_entry_compiles_the_exact_mode_chain_and_conflict_guard(self):
        root = Path(__file__).resolve().parents[1]
        entry = root/'native'/'zeroos'/'InstallerEntry.m'
        emit = runpy.run_path(str(root/'scripts/installer-entry-build.py'))['_payload_header']
        official_header = emit(root, qualification=False, unified_official=True)
        mode_marker = '#define INSTALLER_UNIFIED_PAYLOAD 1\n'
        self.assertIn(mode_marker, official_header[:160])
        self.assertNotIn(mode_marker, emit(root, qualification=False)[:160])
        with tempfile.TemporaryDirectory(prefix='zeroos-entry-preprocessor-fixture-') as name:
            folder = Path(name)
            (folder/'installer-entry-native.h').write_text(
                'static const InstallerNativePin installerNativePins[] = {{"fixture.dylib","fixture","0",1,0,1,{0}}};\n')
            (folder/'installer-entry-stdlib.h').write_text(
                'extern const unsigned char zeroos_installer_stdlib[];\n'
                'static const FrozenModule installerFrozenModules[] = {{"fixture",zeroos_installer_stdlib,1}};\n')
            pins = folder/'installer-entry-pins.h'
            compiler = ['/usr/bin/xcrun', 'clang', '-E', '-target', 'arm64-apple-macos13.0',
                        '-fobjc-arc', '-fblocks', '-I', str(folder)]
            conflict = 'The unified official installer cannot combine legacy or qualification dispatch'
            mismatch = 'The native installer mode and sealed Python payload must match'
            for fresh, qualification, official, payload, expected, error in (
                (0, 0, False, None, 'LegacyUpdate', None),
                (1, 0, False, None, 'LegacyFresh', None),
                (0, 1, False, None, 'OwnerQualification', None),
                (0, 0, True, 1, 'UnifiedOfficial', None),
                (1, 0, True, 1, None, conflict),
                (0, 1, True, 1, None, conflict),
                (0, 0, True, None, None, mismatch),
                (0, 0, False, 1, None, mismatch),
            ):
                with self.subTest(fresh=fresh, qualification=qualification, official=official, payload=payload):
                    payload_mode = '' if payload is None else mode_marker
                    pins.write_text(f'#define INSTALLER_OWNER_QUALIFICATION {qualification}\n'
                                    '#define INSTALLER_PYTHON_DIRECTORY "fixture"\n'
                                    + payload_mode +
                                    'static const char INSTALLER_PYTHON_PROGRAM[] = "pass";\n')
                    # The actual build leaves INSTALLER_UNIFIED_OFFICIAL undefined.
                    defines = [f'-DINSTALLER_FRESH={fresh}']
                    if official:
                        defines.append('-DINSTALLER_UNIFIED_OFFICIAL=1')
                    result = subprocess.run([*compiler, *defines, str(entry)], capture_output=True,
                                            text=True, timeout=30)
                    if error is not None:
                        self.assertNotEqual(result.returncode, 0)
                        self.assertIn(error, result.stderr)
                        continue
                    self.assertEqual(result.returncode, 0, result.stderr)
                    declarations = [line.strip() for line in result.stdout.splitlines()
                                    if 'const InstallerEntryMode mode =' in line]
                    self.assertEqual(declarations, [f'const InstallerEntryMode mode = InstallerEntry{expected};'])
                    self.assertEqual('int zeroos_installer_approve_fresh(' in result.stdout, official)
                    self.assertEqual('int zeroos_installer_approve_missing_apps(' in result.stdout, official)
                    guard = 'if (installerPublicActionRequiresSupportedHost(argv[1]) &&'
                    self.assertEqual(guard in result.stdout, official)
                    if official:
                        self.assertLess(result.stdout.index(guard), result.stdout.rindex('runEmbeddedPython(runtime,path,argv[1])'))
                        self.assertFalse('return runInstallerFinder();' in result.stdout)
                        self.assertTrue('if (argc != 2) return 2;' in result.stdout)

    def test_native_update_preserves_the_existing_prompt(self):
        entry = Path(__file__).resolve().parents[1]/'native'/'zeroos'/'InstallerEntry.m'
        source = entry.read_text()
        self.assertRegex(source, r'int zeroos_installer_approve\(const char \*pin\)\s*\{\s*'
                                 r'return approveInstalledAction\(pin, @"Approve the verified zeroOS update"\);\s*\}')
        self.assertIn('[NSString stringWithFormat:@"%@ (%.*s)", message, 12, pin]', source)


class EmbeddedOfficialRoutingTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(__file__).resolve().parents[1]
        self.payload = runpy.run_path(str(self.root/'scripts/installer-entry-build.py'))['_payload']

    def test_official_payload_cannot_include_legacy_grant_or_fixture_mode(self):
        for options in ({'qualification': True}, {'fresh': True},
                        {'activation_grant': b'disposable legacy grant'},
                        {'finder_signer': 'f'*40}):
            with self.subTest(options=options), self.assertRaises(ValueError):
                self.payload(self.root, unified_official=True, **({'qualification': False} | options))

        program = self.payload(self.root, qualification=False, unified_official=True)
        data, entry, *_ = ast.parse(program).body
        self.assertEqual(entry.targets[0].id, 'ENTRY')
        self.assertEqual(ast.literal_eval(entry.value), 'installer_unified_entry')
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(ast.literal_eval(data.value), validate=True))) as archive:
            members = set(archive.namelist())
        self.assertIn('installer_unified_entry.py', members)
        # Legacy module names can be shared imports. Grant and qualification resources are separate.
        self.assertTrue({'installer-update-activation-v1.json', 'installer_owner_qualification_entry.py',
                         'installer_native_fixture.py', 'installer_issuer_fixture.py'}.isdisjoint(members))
        self.assertNotIn('activation_grant', program)

        refusal = b'{"protocol":1,"state":"delivery-unverified"}\n'
        with tempfile.TemporaryDirectory(prefix='zeroos-official-entry-fixture-') as name:
            embedded = Path(name)/'embedded.py'
            embedded.write_text(program)
            for args, status, output in (
                (['--finder-check'], 0, refusal),
                (['--finder-open'], 2, b''),
                (['--installed-cutover'], 2, b''),
                (['--installed-cutover-outcome'], 2, b''),
                (['--owner-authority-check'], 2, b''),
                (['--review-enrolled-history'], 2, b''),
                (['--unknown'], 2, b''),
                (['--finder-install'], 76, b''),
                (['--finder-finish'], 76, b''),
                (['--finder-update'], 76, b''),
                (['--finder-remove'], 76, b''),
            ):
                with self.subTest(args=args):
                    child = subprocess.run(['/usr/bin/python3', '-I', '-B', '-S', str(embedded), *args],
                                           cwd=name, input=b'zeroos-finder/1\n', capture_output=True, timeout=10)
                    self.assertEqual((child.returncode, child.stdout, child.stderr), (status, output, b''))

    def test_generated_official_program_refuses_every_routing_fallback(self):
        with tempfile.TemporaryDirectory(prefix='zeroos-official-entry-fixture-') as name:
            fixture = Path(name)
            scripts = fixture/'scripts'
            scripts.mkdir()
            for leaf in ('installer_unified_entry.py', 'installer_public_chooser.py', 'deny-build-network.sb'):
                source = self.root/'scripts'/leaf
                if source.is_file():
                    (scripts/leaf).write_bytes(source.read_bytes())
            contract = fixture/'shared/contracts/contentLayout.json'
            contract.parent.mkdir(parents=True)
            contract.write_text('{}')
            for leaf in ('installer_finder', 'installer_production_issuer', 'installer_fresh',
                         'installer_owner_qualification_entry'):
                (scripts/(leaf+'.py')).write_text('raise AssertionError("legacy dispatch reached")\n')
            (scripts/'installer_owner_profile_cms.py').write_text('def serve_profile(): return 42\n')
            program = self.payload(fixture, qualification=False, unified_official=True)
            for args, status in (
                ([], 2),
                (['--finder-check'], 2),
                (['--finder-update'], 76),
                (['--finder-open'], 2),
                (['--installed-cutover'], 2),
                (['--installed-cutover-outcome'], 2),
                (['--finder-install'], 76),
                (['--finder-finish'], 76),
                (['--verify-provisioning-profile'], 42),
                (['--owner-authority-check'], 2),
                (['--review-enrolled-history'], 2),
                (['--verify-provisioning-profile', '--finder-install'], 2),
                (['--finder-install', '--finder-finish'], 2),
            ):
                with self.subTest(args=args):
                    child = subprocess.run(['/usr/bin/python3', '-I', '-B', '-S', '-c', program, *args],
                                           cwd=fixture, input=b'', capture_output=True, timeout=10)
                    self.assertEqual(child.returncode, status, child.stderr)

            refusal = b'{"protocol":1,"state":"delivery-unverified"}\n'
            for args, status, output in (
                (['--finder-check'], 0, refusal),
                (['--finder-check', 'extra'], 2, b''),
                (['--finder-check', '--finder-install'], 2, b''),
                (['--finder-install', '--finder-check'], 2, b''),
            ):
                with self.subTest(valid_check_input=args):
                    child = subprocess.run(['/usr/bin/python3', '-I', '-B', '-S', '-c', program, *args],
                                           cwd=fixture, input=b'zeroos-finder/1\n',
                                           capture_output=True, timeout=10)
                    self.assertEqual((child.returncode, child.stdout, child.stderr), (status, output, b''))


if __name__=='__main__':
    unittest.main()
