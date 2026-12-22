"""Exercise the actual shell script's reserved-target validator on disposable paths."""
import os
import importlib.util
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('restore-zeroos-data.sh').read_text()
VALIDATOR = SCRIPT.split("<<'PYRESERVE'\n", 1)[1].split('\nPYRESERVE', 1)[0]

class ReservationTests(unittest.TestCase):
    def check(self, mutation, accepted, optimized=False):
        with tempfile.TemporaryDirectory(prefix='restore-reservation-test-') as temporary:
            root = Path(temporary).resolve()
            target = root / 'zeroos-restore-parent.ABC123'
            target.mkdir(mode=0o700)
            s = target.stat()
            identity = f'{s.st_dev}:{s.st_ino}'
            chosen, identity = mutation(root, target, identity)
            result = subprocess.run([sys.executable, '-', str(chosen), identity], input=VALIDATOR,
                                    text=True, capture_output=True,
                                    env={'PATH': '/usr/bin:/bin', 'TMPDIR': str(root), 'PYTHONOPTIMIZE': '1' if optimized else '0'})
            self.assertEqual(result.returncode == 0, accepted, result.stderr)
            if accepted:
                self.assertEqual(result.stdout.strip(), str(target))
            self.assertTrue(target.exists(), 'validation must not delete the reservation')

    def test_exact_private_empty_reservation(self):
        self.check(lambda root, p, identity: (p, identity), True)

    def test_wrong_inode(self):
        self.check(lambda root, p, identity: (p, '0:0'), False)

    def test_optimized_python_still_refuses_wrong_inode(self):
        self.check(lambda root, p, identity: (p, '0:0'), False, optimized=True)

    def test_nonempty(self):
        def mutate(root, p, identity):
            (p / 'retained').write_text('synthetic bytes')
            return p, identity
        self.check(mutate, False)

    def test_permissions(self):
        def mutate(root, p, identity):
            p.chmod(0o755)
            return p, identity
        self.check(mutate, False)

    def test_symlink(self):
        def mutate(root, p, identity):
            alias = root / 'zeroos-restore-parent.DEF456'
            alias.symlink_to(p, target_is_directory=True)
            return alias, identity
        self.check(mutate, False)

    def test_unreserved_name(self):
        def mutate(root, p, identity):
            other = root / 'owner-folder'
            other.mkdir(mode=0o700)
            s = other.stat()
            return other, f'{s.st_dev}:{s.st_ino}'
        self.check(mutate, False)

    def test_outside_temporary_parent(self):
        def mutate(root, p, identity):
            other = root / 'nested' / 'zeroos-restore-parent.DEF456'
            other.mkdir(parents=True, mode=0o700)
            s = other.stat()
            return other, f'{s.st_dev}:{s.st_ino}'
        self.check(mutate, False)

class RestoreShellCustodyTests(unittest.TestCase):
    def test_success_failure_and_replaced_reservation(self):
        sources = Path(__file__).resolve().parent
        spec = importlib.util.spec_from_file_location("inventory_fixture", sources / "r07-1-backup-inventory.py")
        fixture = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(fixture)
        with tempfile.TemporaryDirectory(prefix="shell-custody-") as td:
            root = Path(td).resolve()
            factory = fixture.ExactInventoryTests()
            factory.temporary = root
            backup = factory.make_backup()
            release = root / "release"
            scripts = release / "scripts"
            scripts.mkdir(parents=True)
            shutil.copyfile(sources / "backup-python.sh", scripts / "backup-python.sh")
            shutil.copyfile(sources / "restore-zeroos-data.sh", scripts / "restore-zeroos-data.sh")
            (scripts / "qualify-zeroos-restore.ts").touch()
            loader = release / "node_modules/tsx/dist/loader.mjs"
            loader.parent.mkdir(parents=True)
            loader.touch()
            node = root / "synthetic-qualification"
            (scripts / "owned_runtime.py").write_text(f"print({str(node)!r})\n")
            (scripts / "backup_inventory.py").write_text(
                "import os,runpy,sys\nfrom pathlib import Path\n"
                f"sys.path.insert(0,{str(sources)!r})\n"
                "if sys.argv[1]=='restore' and os.environ['SCENARIO']=='parent-replaced':\n"
                "    p=Path(sys.argv[3]).parent;p.rename(p.with_name('saved-original'));p.mkdir(mode=0o700)\n"
                "    (p/'sentinel').write_text('unrelated');sys.exit(9)\n"
                f"runpy.run_path({str(sources/'backup_inventory.py')!r},run_name='__main__')\n")
            report_owner = root / "synthetic-report-writer.py"
            report_owner.write_text(
                "import os,sys\nfrom pathlib import Path\n"
                "p=Path(os.environ['HOME'])/'zeroos-restore.data/RESTORE-QUALIFICATION.json'\n"
                "with p.open('x') as f:\n"
                " s=os.fstat(f.fileno());f.write('{}');os.write(8,f'\\n{s.st_dev}:{s.st_ino}'.encode())\n")
            with report_owner.open("a") as stream:
                stream.write(
                    "scenario=os.environ['SCENARIO'];tree=p.parent;reservation=tree.parent\n"
                    "if scenario=='qualified-tree-replaced':\n"
                    " tree.rename(tree.with_name('saved-tree'));tree.mkdir();p.write_text('unrelated')\n"
                    "elif scenario=='report-replaced':\n"
                    " p.rename(p.with_name('saved-report'));p.write_text('unrelated')\n"
                    "elif scenario=='payload-replaced':\n"
                    " payload=tree/'ZeroOS/assets';payload.rename(tree/'saved-assets');payload.mkdir();(payload/'sentinel').write_text('unrelated')\n"
                    "elif scenario=='qualified-parent-replaced':\n"
                    " reservation.rename(reservation.with_suffix('.saved'));reservation.mkdir(mode=0o700);tree.mkdir();p.write_text('unrelated')\n")
            node.write_text(
                "#!/bin/sh\n"
                "case \"$SCENARIO\" in\n"
                "  success|qualified-tree-replaced|report-replaced|payload-replaced|qualified-parent-replaced) \"$SYNTHETIC_PYTHON\" \"$SYNTHETIC_REPORT_WRITER\"; echo qualification_overall=PASS;;\n"
                "  fail) \"$SYNTHETIC_PYTHON\" \"$SYNTHETIC_REPORT_WRITER\"; exit 1;;\n"
                "  nested-replaced) mv \"$HOME/zeroos-restore.data/ZeroOS/assets\" \"$HOME/../saved-assets\"; mkdir \"$HOME/zeroos-restore.data/ZeroOS/assets\"; echo unrelated > \"$HOME/zeroos-restore.data/ZeroOS/assets/sentinel\"; exit 1;;\n"
                "esac\n")
            node.chmod(0o700)
            for i, scenario in enumerate(("success", "fail", "parent-replaced", "nested-replaced",
                                          "qualified-tree-replaced", "report-replaced", "payload-replaced", "qualified-parent-replaced")):
                with self.subTest(scenario=scenario):
                    parent = root / f"zeroos-restore-parent.ARC00{i}"
                    parent.mkdir(mode=0o700)
                    st = parent.stat()
                    r = subprocess.run(["/bin/bash", str(scripts / "restore-zeroos-data.sh"), str(backup),
                                        "--reserved-parent", str(parent), f"{st.st_dev}:{st.st_ino}"],
                                       env={"SYNTHETIC_PYTHON":sys.executable,"SYNTHETIC_REPORT_WRITER":str(report_owner),"SCENARIO":scenario,"TMPDIR":str(root),"HOME":str(root),"PATH":"/usr/bin:/bin","PYTHONDONTWRITEBYTECODE":"1"},
                                       text=True,capture_output=True)
                    self.assertEqual(r.returncode == 0, scenario == "success", r.stderr)
                    if scenario == "success":
                        self.assertIn("qualification_overall=PASS", r.stdout)
                        self.assertTrue((parent / "zeroos-restore.data/RESTORE-INFO.txt").is_file())
                    elif scenario == "fail":
                        self.assertFalse(parent.exists(),r.stderr)
                    elif scenario == "parent-replaced":
                        self.assertEqual((parent / "sentinel").read_text(),"unrelated")
                        self.assertTrue((root / "saved-original").is_dir())
                    elif scenario == "nested-replaced":
                        self.assertTrue((parent / "zeroos-restore.data/ZeroOS/assets/sentinel").is_file())
                        self.assertTrue((root / "saved-assets").is_dir())
                    else:
                        self.assertNotIn("Restore complete.", r.stdout)
                        tree = parent / "zeroos-restore.data"
                        sentinel = tree / ("ZeroOS/assets/sentinel" if scenario=="payload-replaced" else "RESTORE-QUALIFICATION.json")
                        self.assertEqual(sentinel.read_text(), "unrelated")


if __name__ == '__main__':
    unittest.main()
