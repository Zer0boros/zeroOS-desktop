"""Bounded source guards supplement injected native handles; no modal/app/services."""
from pathlib import Path
import unittest
ROOT=Path(__file__).resolve().parents[3]
class CustodyTests(unittest.TestCase):
 def test_central_appkit_quit_has_cancel_and_awaited_settlement(self):
  source=(ROOT/'native/zeroos/ControllerApp.swift').read_text()
  self.assertIn('guard host.quitNeedsShutdown else{return .terminateNow}',source)
  self.assertIn('alert.addButton(withTitle:"Cancel")',source)
  self.assertIn('alert.addButton(withTitle:"Shut down zeroOS and quit")',source)
  self.assertIn('guard alert.runModal() == .alertSecondButtonReturn else{return .terminateCancel}',source)
  self.assertIn('let settled=await host.shutdown(confirmChat:ControllerWindow.confirmChatShutdown)',source)
  self.assertIn('reply(toApplicationShouldTerminate:settled)',source)
  self.assertIn('if quitPending {return .terminateLater}',source)
 def test_window_and_application_lifetime_do_not_add_cleanup_or_adoption(self):
  app=(ROOT/'native/zeroos/ControllerApp.swift').read_text();host=(ROOT/'native/zeroos/ControllerHost.swift').read_text();window=(ROOT/'native/zeroos/ControllerWindow.swift').read_text()
  self.assertIn('applicationShouldTerminateAfterLastWindowClosed',app)
  self.assertIn('view.show();return true',app)
  self.assertIn('applicationWillTerminate(_ notification:Notification){view.dispose()}',app)
  self.assertIn('process.interrupt()',host)
  for forbidden in ['process.terminate(', 'kill(', 'setpgid(', 'PDEATHSIG', 'deinit', 'WKWebView']:
   self.assertNotIn(forbidden,host+app+window)
 def test_controller_and_viewer_build_targets_are_separate(self):
  viewer=(ROOT/'native/zer0/build-release.py').read_text()+(ROOT/'native/zer0/build-dev.py').read_text()
  self.assertNotIn('native/zeroos',viewer)
  self.assertNotIn('ControllerHost.swift',viewer)
  controller=(ROOT/'native/zeroos/ControllerWindow.swift').read_text()
  self.assertIn('host.entryForOpen(start:start)',controller)
  entry=(ROOT/'native/zeroos/HostEntryClient.swift').read_text()
  self.assertIn('http://127.0.0.1:8080/',entry)
  self.assertNotIn('http://127.0.0.1:8090/',entry)
  self.assertIn('http://127.0.0.1:8090/zer0.html',(ROOT/'native/zer0/SessionHost.swift').read_text())
 def test_latched_pair_fallback_names_no_slot_burning_action(self):
  entry=(ROOT/'native/zeroos/HostEntryClient.swift').read_text()
  self.assertIn('static let pairingPausedText="Pairing paused. Report this message."',entry)
  self.assertIn('pairingStatus=Self.pairingPausedText',entry)
  self.assertNotIn('Use Disconnect all',entry)
if __name__=='__main__':unittest.main()
