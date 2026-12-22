"""The production Finder issuer accepts authority only from its verified delivery and presenter."""
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch
import os
import tempfile
import unittest

import installer_public_delivery as carrier
import installer_production_issuer as issuer


class OfficialRouteTests(unittest.TestCase):
    def test_external_package_verifier_cannot_make_an_enrolled_delivery(self):
        with self.assertRaises(TypeError):
            issuer._AuthenticatedEnrolledDelivery((Path('/fixture'), 'a','b'), Path('/fixture'),
                                                  Path('/Applications'), None, {}, lambda: {})

    def test_account_home_uses_the_login_record_with_environment_overrides(self):
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            marker = path/'keep'
            marker.write_bytes(b'original')
            records = {701: path/'first', 907: path/'second'}
            for uid, home in records.items():
                with self.subTest(uid=uid), ExitStack() as context:
                    context.enter_context(patch.dict(os.environ, HOME=temp, TMPDIR=temp))
                    context.enter_context(patch.object(os, 'getuid', return_value=uid))
                    context.enter_context(patch.object(os, 'geteuid', return_value=uid))
                    context.enter_context(patch.object(carrier, '_console_uid', return_value=uid))
                    lookup = context.enter_context(patch.object(carrier.pwd, 'getpwuid',
                        return_value=SimpleNamespace(pw_uid=uid, pw_dir=str(home))))
                    self.assertEqual(carrier._account_home(), home)
                    lookup.assert_called_once_with(uid)
            self.assertEqual(list(path.iterdir()), [marker])
            self.assertEqual(marker.read_bytes(), b'original')

    def test_held_package_and_ancestors_are_rechecked_before_return(self):
        with tempfile.TemporaryDirectory() as temp, ExitStack() as stack:
            parent = os.open(temp, os.O_RDONLY | os.O_DIRECTORY)
            stack.callback(os.close, parent)
            item = Path(temp)/'proof'
            item.write_bytes(b'fixture')
            custody = carrier._DeliveryCustody()
            with custody:
                fd = carrier._pin(custody, parent, 'proof', directory=False)
                custody.check_current()
                self.assertEqual(os.pread(fd,7,0),b'fixture')
            with self.assertRaises(ValueError):
                custody.check_current()


    def test_confirmed_install_repeats_admission_and_binds_the_read_only_offer(self):
        from contextlib import contextmanager, nullcontext
        from types import SimpleNamespace
        from unittest.mock import Mock
        import installer_official_actions as entry
        from installer_public_chooser import CheckResult
        import tempfile
        import native_installation as installation
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        home = Path(scratch.name)
        # An enrolled login already has its installer folder; a clean Mac takes the Fresh path.
        (home/installation.SUPPORT).mkdir(parents=True, mode=0o700)
        delivery = SimpleNamespace(running_issuer=lambda: {'engine':5}, home=home, applications=Path('/Applications'))
        volume, authority, request = object(), Mock(), object()
        guards = []
        @contextmanager
        def guard(_):
            guards.append('held')
            try:
                yield 7
            finally:
                guards.pop()
        def install(actual, bound_delivery, actual_volume, actual_authority, running):
            self.assertEqual(guards, ['held'])
            self.assertIs(actual, request)
            self.assertIs(actual_authority, authority)
            self.assertIs(bound_delivery, delivery)
            self.assertIs(actual_volume, volume)
            self.assertEqual(running(), delivery.running_issuer())
            return {'state':'committed', 'reason':'handoff', 'stamped':True}
        with patch('installer_finder.single_finder_writer', side_effect=guard), \
             patch('installer_missing_apps_writer.install_missing_apps', side_effect=install) as writer, \
             patch.object(entry, '_checked_destination', side_effect=[(CheckResult.EARLIER_INSTALLATION, None),
                                                                      (CheckResult.CHECK_INSTALL_KEEP_DATA, request)]):
            self.assertNotEqual(entry._confirmed_install(delivery, volume, authority), 0)
            writer.assert_not_called()
            self.assertFalse(guards)
            self.assertEqual(entry._confirmed_install(delivery, volume, authority), 0)
            self.assertFalse(guards)

if __name__ == '__main__':
    unittest.main()
