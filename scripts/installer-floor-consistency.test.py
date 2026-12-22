"""Settlement consistency for the enrolled witness catalog, using already decoded observations."""
from types import SimpleNamespace
import unittest

from installer_floor_admission import _settled
from installer_maintenance_engine import CutoverRefusal


class SettlementTests(unittest.TestCase):
    def setUp(self):
        self.fresh = '0'*32
        self.first = '1'*32
        self.second = '2'*32
        self.witness = {'kind':'fresh','transaction':self.fresh,'target':'a','issuer':{'engine':2},
                        'settlement':{'nonce':self.fresh,'receiptSHA256':'receipt'}, 'priorFloor':None}
        self.witnesses = {self.fresh:('w0',self.witness)}
        self.rows = []
        self.selected = 'a'
        self.floor = {'writer':{'engine':4}, 'floor':2, 'settledBy':'w0'}

    def attempt(self, tx, target, previous, prior_tx, prior_pin, state='committed'):
        self.rows.append(SimpleNamespace(tx=tx, state=state, previous=previous, target=target, action='update',
                                         binding=tx, prior_commit=prior_tx, reached_checks_passed=True))
        self.witnesses[tx] = (tx,{'kind':'update','target':target,'issuer':{'engine':3},'transaction':tx,
                                 'settlement':{'journalBinding':tx}, 'priorFloor':prior_pin})
        if state=='committed':
            self.selected=target
            self.floor = {'writer':{'engine':4}, 'floor':4,'settledBy':tx}

    def observe(self):
        committed = tuple(row.tx for row in self.rows if row.state=='committed' and row.action != 'place-apps')
        history = SimpleNamespace(tip=self.selected,committed=committed,attempts=tuple(self.rows))
        return _settled(self.witnesses, self.floor, 'current-floor', history, 'a', 'receipt')

    def test_selected_fresh_then_two_advancing_updates(self):
        self.observe()
        self.attempt(self.first,'b','a',None,'first-floor')
        self.observe()
        self.attempt(self.second,'c','b',self.first,'second-floor')
        self.observe()

    def test_later_forward_commit_does_not_legitimize_a_floor_witness_for_equal_tip(self):
        self.attempt(self.first, 'a', 'a', None, 'first-floor')
        self.rows[-1].action = 'place-apps'
        self.attempt(self.second, 'c', 'a', None, 'first-floor')
        with self.assertRaises(CutoverRefusal):
            self.observe()
        del self.witnesses[self.first]
        self.observe()

    def test_every_final_record_must_belong_to_authenticated_history(self):
        self.attempt(self.first,'b','a',None,'first-floor')
        self.witnesses[self.second] = (self.second,{**self.witnesses[self.first][1],'transaction':self.second})
        with self.assertRaises(CutoverRefusal):
            self.observe()

    def test_every_committed_edge_needs_its_own_final_record(self):
        self.attempt(self.first,'b','a',None,'first-floor')
        self.attempt(self.second,'c','b',self.first,'second-floor')
        self.witnesses.pop(self.first)
        with self.assertRaises(CutoverRefusal):
            self.observe()

    def test_reversible_siblings_must_share_the_same_prior_floor(self):
        self.attempt(self.first,'b','a',None,'prior-one','rolled-back')
        self.attempt(self.second,'c','a',None,'prior-two')
        with self.assertRaises(CutoverRefusal):
            self.observe()

    def test_predecessor_cannot_be_its_own_current_floor(self):
        self.attempt(self.first,'b','a',None,'current-floor')
        with self.assertRaises(CutoverRefusal):
            self.observe()

    def test_reversible_latest_state_uses_current_floor(self):
        self.attempt(self.first,'b','a',None,'current-floor','rolled-back')
        self.observe()
        self.witnesses[self.first][1]['priorFloor'] = 'another'
        with self.assertRaises(CutoverRefusal):
            self.observe()


if __name__ == '__main__':
    unittest.main()
