package adapter

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
	"tailscale.com/types/views"
	relay "zeroos.invalid/p3-sidecar"
)

const service = "srvabcdefghijklmnop"

func pub(n int) key.NodePublic {
	var p key.NodePublic
	if err := p.UnmarshalText([]byte(fmt.Sprintf("nodekey:%064x", n))); err != nil {
		panic(err)
	}
	return p
}
func selection() Selection {
	return Selection{ServiceID: service, UnixPath: "/private/tmp/p3-test.sock", TailnetID: "tailnet-synthetic", SelfStableID: "self-synthetic", SelfKey: pub(1)}
}
func tags(s ...string) *views.Slice[string] { v := views.SliceOf(s); return &v }
func status(id int) *ipnstate.PeerStatus {
	return &ipnstate.PeerStatus{ID: tailcfg.StableNodeID(fmt.Sprintf("peer-%d", id)), NodeID: tailcfg.NodeID(id), PublicKey: pub(id), Tags: tags("tag:zeroos-phone-" + service)}
}
func node(id int) *tailcfg.Node {
	p := status(id)
	return &tailcfg.Node{ID: p.NodeID, StableID: p.ID, Key: p.PublicKey, Tags: p.Tags.AsSlice(), MachineAuthorized: true}
}
func baseline() *ipn.Notify {
	s := selection()
	state := ipn.Running
	return &ipn.Notify{SessionID: "synthetic-session", State: &state, InitialStatus: &ipnstate.Status{
		BackendState: "Running", HaveNodeKey: true, CurrentTailnet: &ipnstate.TailnetStatus{StableID: tailcfg.StableTailnetID(s.TailnetID)},
		Self: &ipnstate.PeerStatus{NodeID: 1, ID: tailcfg.StableNodeID(s.SelfStableID), PublicKey: s.SelfKey, Tags: tags(s.serverTag())},
		Peer: map[key.NodePublic]*ipnstate.PeerStatus{pub(2): status(2), pub(3): status(3)},
	}}
}

type fakeClient struct {
	watch func(context.Context, ipn.NotifyWatchOpt) (Watch, error)
	who   func(context.Context, string, string) (*apitype.WhoIsResponse, error)
}

func (c *fakeClient) WatchIPNBus(ctx context.Context, m ipn.NotifyWatchOpt) (Watch, error) {
	return c.watch(ctx, m)
}
func (c *fakeClient) WhoIsProto(ctx context.Context, p, a string) (*apitype.WhoIsResponse, error) {
	return c.who(ctx, p, a)
}
func testEvidence(t *testing.T) *evidence {
	t.Helper()
	e := newEvidence(selection())
	e.client = &fakeClient{who: func(_ context.Context, p, a string) (*apitype.WhoIsResponse, error) {
		if p != "tcp" {
			t.Error("wrong proto")
		}
		id := 2
		if a == "three" {
			id = 3
		}
		return &apitype.WhoIsResponse{Node: node(id)}, nil
	}}
	if !e.apply(baseline()) {
		t.Fatal("baseline")
	}
	t.Cleanup(func() { e.invalidate(); e.workers.Wait() })
	return e
}
func lease(t *testing.T, e *evidence, a string) relay.Lease {
	t.Helper()
	l, err := e.Lookup(context.Background(), a)
	if err != nil {
		t.Fatal(err)
	}
	return l
}
func closed(ch <-chan struct{}) bool {
	select {
	case <-ch:
		return true
	default:
		return false
	}
}
func wait(t *testing.T, ch <-chan struct{}) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(time.Second):
		t.Fatal("bounded wait")
	}
}
func TestSelection(t *testing.T) {
	s := selection()
	if !s.Valid() {
		t.Fatal("valid")
	}
	for _, change := range []func(*Selection){func(s *Selection) { s.ServiceID = "wrong" }, func(s *Selection) { s.UnixPath = "relative" }, func(s *Selection) { s.UnixPath = "/a/../b" }, func(s *Selection) { s.TailnetID = "" }, func(s *Selection) { s.SelfStableID = "bad\x00" }, func(s *Selection) { s.SelfKey = key.NodePublic{} }} {
		v := s
		change(&v)
		if v.Valid() {
			t.Fatal("invalid accepted")
		}
	}
}
func TestInitialSnapshotRefusals(t *testing.T) {
	cases := map[string]func(*ipn.Notify){
		"missing": func(n *ipn.Notify) { n.InitialStatus = nil }, "session": func(n *ipn.Notify) { n.SessionID = "" }, "state": func(n *ipn.Notify) { n.State = nil }, "stale state": func(n *ipn.Notify) { n.InitialStatus.BackendState = "NeedsLogin" }, "key flag": func(n *ipn.Notify) { n.InitialStatus.HaveNodeKey = false }, "auth url": func(n *ipn.Notify) { n.InitialStatus.AuthURL = "synthetic" }, "tailnet": func(n *ipn.Notify) { n.InitialStatus.CurrentTailnet = nil }, "wrong tailnet": func(n *ipn.Notify) { n.InitialStatus.CurrentTailnet.StableID = "other" }, "missing self": func(n *ipn.Notify) { n.InitialStatus.Self = nil }, "self id": func(n *ipn.Notify) { n.InitialStatus.Self.NodeID = 0 }, "self stable": func(n *ipn.Notify) { n.InitialStatus.Self.ID = "other" }, "self key": func(n *ipn.Notify) { n.InitialStatus.Self.PublicKey = pub(9) }, "self tags": func(n *ipn.Notify) { n.InitialStatus.Self.Tags = tags("tag:other") }, "self expired": func(n *ipn.Notify) { n.InitialStatus.Self.Expired = true }, "self expiry": func(n *ipn.Notify) { v := time.Now().Add(-time.Second); n.InitialStatus.Self.KeyExpiry = &v }, "peer key mismatch": func(n *ipn.Notify) { n.InitialStatus.Peer[pub(2)].PublicKey = pub(4) }, "duplicate node id": func(n *ipn.Notify) { n.InitialStatus.Peer[pub(3)].NodeID = 2 }, "duplicate stable": func(n *ipn.Notify) { n.InitialStatus.Peer[pub(3)].ID = "peer-2" }, "nil peer": func(n *ipn.Notify) { n.InitialStatus.Peer[pub(2)] = nil }, "zero key": func(n *ipn.Notify) {
			p := status(4)
			p.PublicKey = key.NodePublic{}
			n.InitialStatus.Peer[p.PublicKey] = p
		}, "capacity": func(n *ipn.Notify) {
			for i := 4; i < MaxPeers+5; i++ {
				n.InitialStatus.Peer[pub(i)] = status(i)
			}
		},
	}
	for name, change := range cases {
		t.Run(name, func(t *testing.T) {
			e := newEvidence(selection())
			n := baseline()
			change(n)
			if e.apply(n) || e.Current() || !closed(e.Lost()) {
				t.Fatal("did not fail closed")
			}
		})
	}
}
func TestCopiesAndExactWhoIs(t *testing.T) {
	e := newEvidence(selection())
	n := baseline()
	if !e.apply(n) {
		t.Fatal("baseline")
	}
	defer e.invalidate()
	n.InitialStatus.Peer[pub(2)].ID = "mutated"
	n.InitialStatus.Self.ID = "mutated"
	p := node(2)
	e.client = &fakeClient{who: func(_ context.Context, proto, addr string) (*apitype.WhoIsResponse, error) {
		if proto != "tcp" || addr != "100.64.1.2:1234" {
			t.Fatal("address/protocol changed")
		}
		return &apitype.WhoIsResponse{Node: p}, nil
	}}
	l := lease(t, e, "100.64.1.2:1234")
	p.Tags[0] = "tag:mutated"
	p.StableID = "mutated"
	if l.Peer.StableID != "peer-2" || l.Peer.Tags[0] != selection().phoneTag() || !l.Current() {
		t.Fatal("SDK data retained")
	}
}
func TestWhoIsRefusals(t *testing.T) {
	// 69169 B2/H: an omitted/false WhoIs MachineAuthorized alone no longer
	// refuses (real control may omit it); explicit denial is covered in
	// evidence_69169_test.go.
	cases := map[string]func(*tailcfg.Node){"expired": func(p *tailcfg.Node) { p.Expired = true }, "expiry": func(p *tailcfg.Node) { p.KeyExpiry = time.Now().Add(-time.Second) }, "wrong tag": func(p *tailcfg.Node) { p.Tags = []string{"tag:other"} }, "extra tag": func(p *tailcfg.Node) { p.Tags = append(p.Tags, "tag:extra") }, "wrong key": func(p *tailcfg.Node) { p.Key = pub(5) }, "wrong stable": func(p *tailcfg.Node) { p.StableID = "other" }, "missing peer": func(p *tailcfg.Node) { p.ID = 99 }, "zero key": func(p *tailcfg.Node) { p.Key = key.NodePublic{} }}
	for name, change := range cases {
		t.Run(name, func(t *testing.T) {
			e := testEvidence(t)
			p := node(2)
			change(p)
			e.client = &fakeClient{who: func(context.Context, string, string) (*apitype.WhoIsResponse, error) {
				return &apitype.WhoIsResponse{Node: p}, nil
			}}
			if _, err := e.Lookup(context.Background(), "x"); err == nil {
				t.Fatal("admitted")
			}
			if !e.Current() {
				t.Fatal("single refusal killed evidence")
			}
		})
	}
}
func TestPeerIncarnationAndUnrelatedLease(t *testing.T) {
	e := testEvidence(t)
	old, other := lease(t, e, "two"), lease(t, e, "three")
	changed := node(2)
	changed.Online = new(true)
	changed.Name = "benign"
	if !e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{changed}}) || !old.Current() {
		t.Fatal("benign update revoked")
	}
	changed = node(2)
	changed.MachineAuthorized = false
	if !e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{changed}}) || old.Current() || !closed(old.Invalidated) || !other.Current() {
		t.Fatal("scoped denial")
	}
	if !e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{node(2)}}) || old.Current() {
		t.Fatal("regrant revived lease")
	}
	fresh := lease(t, e, "two")
	if !e.apply(&ipn.Notify{PeersRemoved: []tailcfg.NodeID{2}}) || fresh.Current() {
		t.Fatal("removal")
	}
	if !e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{node(2)}}) || fresh.Current() || !other.Current() {
		t.Fatal("readd")
	}
	lease(t, e, "two")
}
func TestEveryAuthorityChangeRevokes(t *testing.T) {
	for name, change := range map[string]func(*tailcfg.Node){"stable": func(p *tailcfg.Node) { p.StableID = "new" }, "key": func(p *tailcfg.Node) { p.Key = pub(5) }, "tag": func(p *tailcfg.Node) { p.Tags = []string{"tag:other"} }, "expiry": func(p *tailcfg.Node) { p.KeyExpiry = time.Now().Add(time.Hour) }, "expired": func(p *tailcfg.Node) { p.Expired = true }} {
		t.Run(name, func(t *testing.T) {
			e := testEvidence(t)
			l := lease(t, e, "two")
			p := node(2)
			change(p)
			if !e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{p}}) || l.Current() || !closed(l.Invalidated) {
				t.Fatal("not revoked")
			}
		})
	}
}
func TestChangeDuringWhoIsCannotAdmit(t *testing.T) {
	e := testEvidence(t)
	entered, release := make(chan struct{}), make(chan struct{})
	var calls int
	var once sync.Once
	e.client = &fakeClient{who: func(context.Context, string, string) (*apitype.WhoIsResponse, error) {
		calls++
		if calls > 1 {
			// 69169 B2/K: a change during WhoIs forces a fresh WhoIs; the stale
			// answer is never used. A failing fresh WhoIs must refuse.
			return nil, ErrUnavailable
		}
		once.Do(func() { close(entered) })
		<-release
		return &apitype.WhoIsResponse{Node: node(2)}, nil
	}}
	done := make(chan error, 1)
	go func() { _, err := e.Lookup(context.Background(), "two"); done <- err }()
	wait(t, entered)
	e.apply(&ipn.Notify{PeersRemoved: []tailcfg.NodeID{2}})
	e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{node(2)}})
	close(release)
	if <-done == nil {
		t.Fatal("changed during await admitted")
	}
	if calls != 2 {
		t.Fatalf("whois calls %d", calls)
	}
}
func TestWatchFailuresAreTerminal(t *testing.T) {
	for name, notify := range map[string]func() *ipn.Notify{
		"nil": func() *ipn.Notify { return nil }, "repeat baseline": baseline, "patch": func() *ipn.Notify { return &ipn.Notify{PeerChangedPatch: []*tailcfg.PeerChange{{NodeID: 2}}} }, "state": func() *ipn.Notify { s := ipn.NeedsLogin; return &ipn.Notify{State: &s} }, "error": func() *ipn.Notify { s := "synthetic secret must not escape"; return &ipn.Notify{ErrMessage: &s} }, "session": func() *ipn.Notify { return &ipn.Notify{SessionID: "new-session"} }, "unknown removal": func() *ipn.Notify { return &ipn.Notify{PeersRemoved: []tailcfg.NodeID{99}} }, "duplicate identity": func() *ipn.Notify {
			p := node(4)
			p.StableID = "peer-2"
			return &ipn.Notify{PeersChanged: []*tailcfg.Node{p}}
		}, "too many changes": func() *ipn.Notify { return &ipn.Notify{PeersRemoved: make([]tailcfg.NodeID, MaxPeers+1)} },
	} {
		t.Run(name, func(t *testing.T) {
			e := testEvidence(t)
			l := lease(t, e, "two")
			if e.apply(notify()) || e.Current() || l.Current() || !closed(l.Invalidated) || !closed(e.Lost()) || e.apply(baseline()) {
				t.Fatal("not terminal")
			}
		})
	}
}
func selfNode() *tailcfg.Node {
	s := selection()
	return &tailcfg.Node{ID: 1, StableID: tailcfg.StableNodeID(s.SelfStableID), Key: s.SelfKey, Tags: []string{s.serverTag()}, MachineAuthorized: true}
}
func TestSelfChangeAndIdleExpiry(t *testing.T) {
	e := testEvidence(t)
	l := lease(t, e, "two")
	p := selfNode()
	p.KeyExpiry = time.Now().Add(60 * time.Millisecond)
	if !e.apply(&ipn.Notify{SelfChange: p}) {
		t.Fatal("self update")
	}
	// Replace expiry before it fires. The old callback must not revoke new state.
	p = selfNode()
	p.KeyExpiry = time.Now().Add(180 * time.Millisecond)
	e.apply(&ipn.Notify{SelfChange: p})
	time.Sleep(90 * time.Millisecond)
	if !l.Current() {
		t.Fatal("old timer revoked replacement")
	}
	wait(t, e.Lost())
	if l.Current() {
		t.Fatal("idle self expiry left lease")
	}
	for name, change := range map[string]func(*tailcfg.Node){"id": func(p *tailcfg.Node) { p.ID = 9 }, "stable": func(p *tailcfg.Node) { p.StableID = "other" }, "key": func(p *tailcfg.Node) { p.Key = pub(4) }, "tag": func(p *tailcfg.Node) { p.Tags = []string{"tag:other"} }, "auth": func(p *tailcfg.Node) { p.MachineAuthorized = false }, "expired": func(p *tailcfg.Node) { p.Expired = true }} {
		t.Run(name, func(t *testing.T) {
			e := testEvidence(t)
			p := selfNode()
			change(p)
			if e.apply(&ipn.Notify{SelfChange: p}) || !closed(e.Lost()) {
				t.Fatal("invalid self survived")
			}
		})
	}
}
func TestLookupCapacityCancellationAndTimeout(t *testing.T) {
	e := testEvidence(t)
	entered := make(chan struct{}, relay.MaxLookups)
	e.client = &fakeClient{who: func(ctx context.Context, _, _ string) (*apitype.WhoIsResponse, error) {
		entered <- struct{}{}
		<-ctx.Done()
		return nil, ctx.Err()
	}}
	var wg sync.WaitGroup
	for i := 0; i < relay.MaxLookups; i++ {
		wg.Add(1)
		// Distinct sources: one source holds at most MaxLookupsPerSource (L3).
		go func() { defer wg.Done(); e.Lookup(context.Background(), fmt.Sprintf("100.64.1.%d:443", i)) }()
	}
	for i := 0; i < relay.MaxLookups; i++ {
		wait(t, entered)
	}
	if _, err := e.Lookup(context.Background(), "excess"); err == nil {
		t.Fatal("excess admitted")
	}
	e.invalidate()
	wg.Wait()
	if len(e.slots) != 0 {
		t.Fatal("lookup retained")
	}
	e = testEvidence(t)
	e.client = &fakeClient{who: func(ctx context.Context, _, _ string) (*apitype.WhoIsResponse, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	}}
	begin := time.Now()
	if _, err := e.Lookup(context.Background(), "two"); err == nil {
		t.Fatal("timeout admitted")
	}
	elapsed := time.Since(begin)
	if elapsed < relay.OperationTimeout || elapsed > time.Second {
		t.Fatalf("timeout %v", elapsed)
	}
}

func TestInitialAuthorizationDenialClosesLease(t *testing.T) {
	e := testEvidence(t)
	l := lease(t, e, "two")
	other := lease(t, e, "three")
	p := node(2)
	p.MachineAuthorized = false
	if !e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{p}}) {
		t.Fatal("full update")
	}
	if l.Current() || !closed(l.Invalidated) || !other.Current() {
		t.Fatal("initial unknown authorization did not synchronously revoke its admitted lease")
	}
}

func TestEnrollmentInputClass(t *testing.T) {
	for _, s := range []string{"", "tskey-auth-synthetic-token"} {
		if !ValidEnrollmentKey(s) {
			t.Fatal("valid synthetic class refused")
		}
	}
	for _, s := range []string{"tskey-client-synthetic", "tskey-api-synthetic", "tskey-auth-", "tskey-auth-synthetic?baseURL=elsewhere", "tskey-auth-synthetic\n", "tskey-auth-☃", "tskey-auth-" + string(make([]byte, 600))} {
		if ValidEnrollmentKey(s) {
			t.Fatal("invalid input class accepted")
		}
	}
}

func TestWatchRetainedCapacity(t *testing.T) {
	e := newEvidence(selection())
	n := baseline()
	for i := 4; i <= MaxPeers+1; i++ {
		n.InitialStatus.Peer[pub(i)] = status(i)
	}
	if len(n.InitialStatus.Peer) != MaxPeers || !e.apply(n) {
		t.Fatal("exact capacity refused")
	}
	if e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{node(MaxPeers + 2)}}) || !closed(e.Lost()) {
		t.Fatal("overflow accepted")
	}
}
