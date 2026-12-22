"""Actual source/assembled native icon qualification; no app or desktop operation."""
import importlib.util
import os
from pathlib import Path
import unittest
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[3]
class IconTests(unittest.TestCase):
    def test_distinct_system_silhouette_preserves_normal_mark_geometry(self):
        source = ROOT / 'native/zeroos/assets/zeroOS-icon.svg'
        self.assertNotEqual(source.read_bytes(), (ROOT / 'native/zer0/assets/ZER0-icon.svg').read_bytes())
        tree = ET.parse(source); ns = {'s': 'http://www.w3.org/2000/svg'}
        silhouette = tree.find('.//s:rect[@id="core-silhouette"]', ns)
        self.assertEqual((silhouette.attrib['width'], silhouette.attrib['height'], silhouette.attrib['rx']), ('904', '904', '202'))
        oval = tree.find('.//s:ellipse[@id="mark-oval"]', ns)
        self.assertEqual({k: oval.attrib[k] for k in ['cx', 'cy', 'rx', 'ry', 'stroke-width']}, {'cx':'15','cy':'21','rx':'13.5','ry':'19.5','stroke-width':'3'})
        accent = tree.find('.//s:rect[@id="mark-accent"]', ns)
        self.assertEqual((accent.attrib['width'], accent.attrib['transform']), ('10', 'rotate(-32 15 21)'))

    @unittest.skipUnless(os.environ.get('ZEROOS_ICON_PROOF'), 'actual generated proof supplied during assembly')
    def test_all_generated_retina_representations(self):
        spec = importlib.util.spec_from_file_location('icon_tools', ROOT / 'native/zer0/build-release.py')
        tools = importlib.util.module_from_spec(spec); spec.loader.exec_module(tools)
        root = Path(os.environ['ZEROOS_ICON_PROOF'])
        self.assertEqual(tools.png_size((root/'zeroOS-1024.png').read_bytes()), (1024,1024))
        self.assertEqual({p.name for p in (root/'zeroOS.iconset').iterdir()}, set(tools.ICON_ENTRIES))
        for name, size in tools.ICON_ENTRIES.items():
            self.assertEqual(tools.png_size((root/'zeroOS.iconset'/name).read_bytes()), (size,size))
        tools.verify_icns(root/'zeroOS.icns')

if __name__ == '__main__': unittest.main()
