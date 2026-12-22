"""Real macOS codec regression, public disposable artwork; no app/signing/GUI calls.
Run: python3 -B native/zer0/tests/icon_roundtrip_test.py
Requires macOS build-tool access (iconutil encoding is unavailable in some sandboxes).
"""
import importlib.util
from pathlib import Path
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location('icon_builder', ROOT / 'native/zer0/build-release.py')
builder = importlib.util.module_from_spec(spec); spec.loader.exec_module(builder)

@unittest.skipUnless(sys.platform == 'darwin', 'macOS system icon codec required')
class IconRoundTripTests(unittest.TestCase):
    def test_both_app_artworks_survive_every_system_icon_representation(self):
        with tempfile.TemporaryDirectory(prefix='zeroos-icon-roundtrip-') as temporary:
            root = Path(temporary)
            builder.compile_swift(['assets/render-icon.swift'], root/'render', root/'cache', 'IconRender', ['AppKit'])
            builder.compile_swift(['tests/IconRoundTripTests.swift'], root/'compare', root/'cache', 'IconCompare', ['AppKit'])
            for role, asset in [('zeroOS', 'zeroos/assets/zeroOS-icon.svg'), ('ZER0', 'zer0/assets/ZER0-closed-icon.svg')]:
                with self.subTest(app=role):
                    iconset = root/(role+'.iconset'); iconset.mkdir()
                    master = root/(role+'.png')
                    subprocess.run([str(root/'render'), str(ROOT/'native'/asset), str(master)], check=True, capture_output=True)
                    for name, size in builder.ICON_ENTRIES.items():
                        subprocess.run([str(root/'render'), str(master), str(iconset/name), str(size)], check=True, capture_output=True)
                    icon = root/(role+'.icns'); builder.write_icns(iconset, icon)
                    builder.verify_icns(icon)
                    decoded = root/(role+'-decoded.iconset')
                    subprocess.run(['/usr/bin/iconutil', '-c', 'iconset', str(icon), '-o', str(decoded)], check=True)
                    self.assertEqual(set(p.name for p in decoded.iterdir()), set(builder.ICON_ENTRIES))
                    result = subprocess.run([str(root/'compare'), str(iconset), str(decoded), 'decoded-export'], capture_output=True, text=True)
                    self.assertEqual(result.returncode, 0, role+' decoded: '+result.stdout+result.stderr)
                    rendered = root/(role+'-rendered'); rendered.mkdir()
                    for name, size in builder.ICON_ENTRIES.items():
                        subprocess.run([str(root/'render'), str(icon), str(rendered/name), str(size)], check=True, capture_output=True)
                    result = subprocess.run([str(root/'compare'), str(iconset), str(rendered)], capture_output=True, text=True)
                    self.assertEqual(result.returncode, 0, role+' AppKit: '+result.stdout+result.stderr)
                    if os.environ.get('ZEROOS_ICON_PREVIEW'):
                        preview = Path(os.environ['ZEROOS_ICON_PREVIEW'])/role
                        shutil.copytree(rendered, preview/'rendered')
                        shutil.copytree(decoded, preview/'decoded')
                        shutil.copy2(icon, preview/(role+'.icns'))
                    # Closed inventory/structure still rejects malformed, duplicate and missing entries.
                    original = icon.read_bytes(); first_size = struct.unpack('>I', original[12:16])[0]
                    variants = [b'corrupt', original[:8]+original[8+first_size:], original+original[8:8+first_size], original+b'junk'+struct.pack('>I',8)]
                    for data in variants:
                        if data[:4] == b'icns': data = data[:4]+struct.pack('>I',len(data))+data[8:]
                        icon.write_bytes(data)
                        with self.assertRaises(ValueError): builder.verify_icns(icon)
                    icon.write_bytes(original)

if __name__ == '__main__': unittest.main()
