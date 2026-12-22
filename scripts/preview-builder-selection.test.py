"""Packaging-only tests: real viewer builder; compiler/icon subprocesses are synthetic."""
import contextlib
import importlib.util
import json
import plistlib
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
spec = importlib.util.spec_from_file_location('viewer_builder', ROOT / 'native/zer0/build-release.py')
b = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)


class FirstUserRuntimeTests(unittest.TestCase):
    def test_preview_interpreter_uses_independent_verified_binding(self):
        import runpy
        import preview_identity as preview
        from installer_owned_signed_python import measure_signed_python
        verify = runpy.run_path(str(ROOT/'native/zeroos/build-paired.py'))['first_user_python_team']
        descriptor = {'independent': True}
        binding = {'team':'ZEROOSTEST','native':{'Python':'a'*64}}
        with patch(measure_signed_python.__module__+'.measure_signed_python', return_value=binding) as measure:
            self.assertIsNone(verify(None, ROOT, {}, None))
            for slot in (None, preview.CODING, preview.LEGACY):
                with self.assertRaises(ValueError):
                    verify(slot, ROOT, {}, descriptor)
            with self.assertRaises(ValueError):
                verify(preview.FIRST_USER, ROOT, {}, None)
            measure.assert_not_called()
            self.assertEqual(verify(preview.FIRST_USER, ROOT, {'ownedPython':binding}, descriptor), 'ZEROOSTEST')
            measure.assert_called_once_with(ROOT, descriptor)
            with self.assertRaises(ValueError):
                verify(preview.FIRST_USER, ROOT, {'ownedPython':{**binding,'native':{}}}, descriptor)


class PreviewBuilderSelection(unittest.TestCase):
    def test_preview_assembles_selected_helper_without_installed_binary(self):
        for slot in b.preview_identity.SLOTS:
            with self.subTest(profile=slot.marker):
                self.assemble_preview(slot)

    def assemble_preview(self, slot):
        with tempfile.TemporaryDirectory() as tmp, contextlib.ExitStack() as stack:
            base = Path(tmp).resolve()
            frontend = base / 'frontend'; frontend.mkdir()
            helper = base / 'helper'; helper.mkdir()
            payload = b'synthetic selected preview helper'
            (helper / 'zer0-key-helper').write_bytes(payload)
            pin = {'schema': 1, 'profile': slot.marker, 'cdhash': 'a' * 40,
                   'sha256': b.preview_identity.digest(helper / 'zer0-key-helper'),
                   'sourceHashes': b.preview_identity.source_hashes(ROOT, slot)}
            verified = []
            def verify(app, selected):
                self.assertEqual(selected, pin)
                self.assertEqual((app / b.key_helper_pin.HELPER_RELATIVE).read_bytes(), payload)
                verified.append(app)
            def command(argv, **kwargs):
                if argv[0] == '/usr/bin/iconutil':
                    decoded = Path(argv[-1]); decoded.mkdir()
                    for name in b.ICON_ENTRIES: (decoded / name).write_bytes(b'png')
            read_helper = stack.enter_context(patch.object(b.preview_identity, 'helper_info', return_value=pin))
            stack.enter_context(patch.object(b.preview_identity, 'verify_embedded', side_effect=verify))
            stack.enter_context(patch.object(b.key_helper_pin, 'committed_pin', side_effect=AssertionError('preview must not require installed helper')))
            stack.enter_context(patch.object(b, 'write_manifest', return_value={'digest': 'b' * 64}))
            stack.enter_context(patch.object(b, 'compile_swift'))
            stack.enter_context(patch.object(b, 'build_dock_artwork'))
            stack.enter_context(patch.object(b.subprocess, 'run', side_effect=command))
            stack.enter_context(patch.object(b, 'write_icns', side_effect=lambda _, target: target.write_bytes(b'icns')))
            stack.enter_context(patch.object(b, 'verify_icns'))
            stack.enter_context(patch.object(b, 'png_size', side_effect=lambda data: (16, 16)))
            # Real loop still validates every decoded name; sizes stand in for synthetic icon bytes.
            stack.enter_context(patch.dict(b.ICON_ENTRIES, {key: 16 for key in b.ICON_ENTRIES}))
            stack.enter_context(patch.object(b, 'verify_bundle', return_value={}))
            stack.enter_context(patch.object(b.sys, 'platform', 'darwin'))
            app = b.build_release(frontend, base / 'output', 'preview-selection', build_version=slot.build, preview_helper=helper)
            read_helper.assert_called_once_with(helper, ROOT, slot=slot)
            info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
            self.assertEqual(info['CFBundleIdentifier'], slot.viewer)
            self.assertEqual(info['ZeroOSPreviewIdentity'], slot.marker)
            self.assertEqual(info['CFBundleVersion'], slot.build)
            self.assertEqual(verified, [app])
            report = json.loads((app.parent / 'release-build-manifest.json').read_text())
            self.assertNotIn(b.key_helper_pin.SOURCE_BINARY, report['sourceHashes'])
            self.assertIn(b.key_helper_pin.SOURCE_PIN, report['sourceHashes'])

    def test_installed_mode_still_refuses_missing_pinned_helper(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve(); frontend = base / 'frontend'; frontend.mkdir()
            with patch.object(b, 'write_manifest', return_value={'digest': 'b' * 64}), patch.object(b, 'compile_swift'), patch.object(b.sys, 'platform', 'darwin'), patch.object(b.key_helper_pin, 'committed_pin', side_effect=b.key_helper_pin.HelperPinError('installed pin refusal')):
                with self.assertRaisesRegex(b.key_helper_pin.HelperPinError, 'installed pin refusal'):
                    b.build_release(frontend, base / 'output', 'installed-selection')

    def test_invalid_preview_refuses_before_compiler_or_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / 'output'
            with patch.object(b.preview_identity, 'helper_info', side_effect=ValueError('preview proof invalid')), patch.object(b, 'compile_swift', side_effect=AssertionError('compiler reached')):
                with self.assertRaisesRegex(ValueError, 'preview proof invalid'):
                    b.build_release('/unused', output, 'preview-selection', build_version=b.preview_identity.BUILD, preview_helper='/invalid')
            self.assertFalse(output.exists())


if __name__ == '__main__': unittest.main()
