import os,tempfile,unittest
from pathlib import Path
from desktop_release import _qualified_dependency_inventories, excluded_from_runtime
from installer_runtime_members import release_tool_member

class Boundary(unittest.TestCase):
    def test_vendor_fonts(self):
        names=['LiberationSans-Regular.ttf','LiberationSans-Bold.ttf','LiberationSans-Italic.ttf','LiberationSans-BoldItalic.ttf','LICENSE_LIBERATION']
        for name in names:
            with self.subTest(name=name),tempfile.TemporaryDirectory() as fresh:
                root=Path(fresh)
                (root/'runtime').mkdir()
                d=root/'node_modules/pdfjs-dist/standard_fonts'
                d.mkdir(parents=True)
                (d/name).write_text('fixture')
                with self.assertRaises(ValueError):_qualified_dependency_inventories(root,None)
        self.assertFalse(release_tool_member('server/document-fonts/LiberationSans-Regular.ttf'))
    def test_pem_is_build_only(self):
        self.assertTrue(excluded_from_runtime('scripts/installer_private_pem.py'))
        self.assertTrue(excluded_from_runtime('scripts/installer_release_command.py'))
if __name__=='__main__':unittest.main()
