"""Release assembly preconditions and corruption checks; no app/service execution."""
import importlib.util
import json
import os
import shutil
import plistlib
import struct
import sys
import zlib
from unittest.mock import patch
from pathlib import Path
import tempfile
import unittest
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[3]
SPEC = importlib.util.spec_from_file_location('release_builder', ROOT / 'native/zer0/build-release.py')
module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(module)

class ReleaseTests(unittest.TestCase):
    def test_missing_entry_refused_without_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            frontend = root / 'frontend'; frontend.mkdir()
            (frontend / 'zer0.html').write_text('offline')
            with self.assertRaises(ValueError):
                module.build_release(frontend, root / 'output', 'zer0-run19-20261008')
            self.assertFalse((root / 'output').exists())

    def test_no_checkout_output_or_frontend_symlink(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); frontend = root / 'frontend'; frontend.mkdir()
            (frontend / 'zer0.html').write_text('offline')
            (frontend / 'index.html').symlink_to(frontend / 'zer0.html')
            with self.assertRaises(ValueError):
                module.build_release(frontend, root / 'output', 'zer0-run19-20261008')
            self.assertFalse((root / 'output').exists())
            with self.assertRaises(ValueError):
                module.validate_output(ROOT / 'generated')

    def test_viewer_target_has_no_serving_or_launcher_dependency(self):
        self.assertNotIn('FrontendServer.swift',module.APP_SOURCES)
        self.assertNotIn('FrontendServiceMain.swift',module.APP_SOURCES)
        self.assertIn('QuitPolicy.swift',module.APP_SOURCES)

    @unittest.skipUnless(sys.platform == 'darwin', 'system ICNS decoder requires macOS')
    def test_synthetic_bundle_returns_verified_icon_metadata_and_refuses_corruption(self):
        # No compiled app prerequisite: exercise the complete verifier/report path.
        # Only the unrelated signed-helper boundary is replaced; ICNS decoding is real.
        def png(size):
            def chunk(tag, body):
                return struct.pack('>I', len(body)) + tag + body + struct.pack('>I', zlib.crc32(tag + body))
            return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0))
                    + chunk(b'IDAT', zlib.compress((b'\0' + b'\x22\x44\x66\xff' * size) * size)) + chunk(b'IEND', b''))
        tags = [('icp4',16),('ic11',32),('icp5',32),('ic12',64),('ic07',128),
                ('ic13',256),('ic08',256),('ic14',512),('ic09',512),('ic10',1024)]
        records = b''.join(tag.encode() + struct.pack('>I', len(data)+8) + data
                           for tag, size in tags for data in [png(size)])
        with tempfile.TemporaryDirectory() as tmp:
            app = Path(tmp) / 'ZER0.app'; resources = app / 'Contents/Resources'
            resources.mkdir(parents=True)
            (app / 'Contents/MacOS').mkdir(); executable = app / 'Contents/MacOS/ZER0'
            executable.write_bytes(b'synthetic executable, never run'); executable.chmod(0o755)
            helper = app / module.key_helper_pin.HELPER_RELATIVE
            helper.parent.mkdir(); helper.write_bytes(b'synthetic helper, never run')
            (app / 'Contents/Info.plist').write_bytes(plistlib.dumps(module.bundle_info()))
            (resources / 'zer0-release.json').write_text(json.dumps({'schema':2,'releaseID':'synthetic','frontendDigest':'a'*64}))
            for layer in ['base','rim']: (resources / ('ZER0-dock-'+layer+'.png')).write_bytes(png(1024))
            icon = resources / 'ZER0.icns'; icon.write_bytes(b'icns'+struct.pack('>I',len(records)+8)+records)
            with patch.object(module.key_helper_pin,'load_pin',return_value={}), patch.object(module.key_helper_pin,'verify_app_helper'):
                result = module.verify_bundle(app)
                self.assertEqual(result['icnsChunks'], ['icp4','ic11','icp5','ic12','ic07','ic13','ic08','ic14','ic09','ic10'])
                self.assertEqual(result['frontendDigest'], 'a'*64)
                self.assertEqual(result['serviceAuthority'], 'ATTACH_ONLY_NO_START_OR_STOP')
                self.assertEqual(len(result['files']), 7)
                icon.write_bytes(b'corrupt')
                with self.assertRaisesRegex(ValueError, 'ICNS invalid'): module.verify_bundle(app)

    @unittest.skipUnless(os.environ.get('ZER0_TEST_APP'), 'real candidate supplied only during bundle qualification')
    def test_copied_bundle_and_corruption_refusal(self):
        app = Path(os.environ['ZER0_TEST_APP'])
        original = module.verify_bundle(app)
        with tempfile.TemporaryDirectory() as tmp:
            copied = Path(tmp).resolve() / 'relocated/ZER0.app'
            shutil.copytree(app, copied)
            self.assertEqual(module.verify_bundle(copied), original)
            for relative in ['Contents/Resources/zer0-release.json', 'Contents/Info.plist', 'Contents/Resources/ZER0.icns']:
                file = copied / relative
                saved = file.read_bytes()
                file.write_bytes(b'corrupt')
                with self.assertRaises((ValueError, KeyError, json.JSONDecodeError, plistlib.InvalidFileException)):
                    module.verify_bundle(copied)
                file.write_bytes(saved)
            (copied / 'Contents/Resources/unmanifested.txt').write_text('unexpected')
            with self.assertRaises(ValueError): module.verify_bundle(copied)

    def test_owner_concept_d_static_icon(self):
        svg = ET.parse(ROOT / 'native/zer0/assets/ZER0-icon.svg')
        ns = {'s':'http://www.w3.org/2000/svg'}
        ellipse = svg.find('.//s:ellipse', ns)
        self.assertIsNotNone(ellipse)
        self.assertEqual({k:ellipse.attrib[k] for k in ['cx','cy','rx','ry','stroke-width']},
                         {'cx':'512','cy':'512','rx':'92','ry':'146','stroke-width':'34'})
        accent = svg.find('.//s:line', ns)
        self.assertEqual({k:accent.attrib[k] for k in ['x1','y1','x2','y2','stroke','stroke-width']},
                         {'x1':'494','y1':'556','x2':'530','y2':'496','stroke':'#f3f6fb','stroke-width':'24'})
        self.assertIsNone(svg.find('.//s:animate', ns))
        self.assertIsNone(svg.find('.//s:animateTransform', ns))
        self.assertIsNone(svg.find('.//s:image', ns), 'no external image dependencies')

    def test_closed_app_icon_uses_zeroos_colours_without_rim(self):
        ns = {'s':'http://www.w3.org/2000/svg'}
        master = ET.parse(ROOT / 'native/zer0/assets/ZER0-icon.svg')
        closed = ET.parse(ROOT / 'native/zer0/assets/ZER0-closed-icon.svg')
        geometry = lambda svg, tag, keys: {k:svg.find('.//s:'+tag, ns).attrib[k] for k in keys}
        self.assertEqual(geometry(closed,'ellipse',['cx','cy','rx','ry','stroke-width']), geometry(master,'ellipse',['cx','cy','rx','ry','stroke-width']))
        self.assertEqual(geometry(closed,'line',['x1','y1','x2','y2','stroke-width']), geometry(master,'line',['x1','y1','x2','y2','stroke-width']))
        text = (ROOT / 'native/zer0/assets/ZER0-closed-icon.svg').read_text()
        self.assertNotIn('stroke-dasharray', text, 'no rim arc')
        self.assertNotIn('#4d86ff', text.lower(), 'no ZER0 blue')
        zeroos = (ROOT / 'native/zeroos/assets/zeroOS-icon.svg').read_text().lower()
        for colour in ['#29443b', '#122820', '#07110f', '#72ae92', '#f5fff8']:
            self.assertIn(colour, text); self.assertIn(colour, zeroos)
        self.assertIsNone(closed.find('.//s:image', ns))
        builder = (ROOT / 'native/zer0/build-release.py').read_text()
        self.assertIn("'native/zer0/assets/ZER0-closed-icon.svg'", builder, 'ICNS renders the closed icon')
        self.assertIn("(ROOT / 'native/zer0/assets/ZER0-icon.svg').read_text()", builder, 'running Dock artwork keeps the blue master')

if __name__ == '__main__': unittest.main()
