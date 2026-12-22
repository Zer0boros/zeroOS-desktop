package adapter

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/ipn"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
	relay "zeroos.invalid/p3-sidecar"
)

// 69169 B3. A peer shaped like real Tailscale control output: MachineAuthorized
// omitted from the JSON (tailcfg json:",omitempty"), Online and LastSeen set,
// KeyExpiry zero (expiry disabled), exactly one phone tag. Decoded through
// encoding/json, exactly as the SDK does, not built with the field set.
func realControlPeer(t *testing.T, id int) *tailcfg.Node {
	t.Helper()
	raw := fmt.Sprintf(`{"ID":%d,"StableID":"peer-%d","Name":"synthetic.invalid.","Key":"nodekey:%064x","KeyExpiry":"0001-01-01T00:00:00Z",`+
		`"Tags":["tag:zeroos-phone-%s"],"Online":true,"LastSeen":"2026-11-12T12:13:00Z","Addresses":["100.64.0.%d/32"]}`, id, id, id, service, id)
	var n tailcfg.Node
	if err := json.Unmarshal([]byte(raw), &n); err != nil {
		t.Fatal(err)
	}
	if n.MachineAuthorized || n.Online == nil || !*n.Online || !n.KeyExpiry.IsZero() {
		t.Fatal("fixture is not real-control shaped")
	}
	return &n
}
func whoIs(n func() *tailcfg.Node) *fakeClient {
	return &fakeClient{who: func(context.Context, string, string) (*apitype.WhoIsResponse, error) {
		return &apitype.WhoIsResponse{Node: n()}, nil
	}}
}
func reasonOf(t *testing.T, err error) relay.Reason {
	t.Helper()
	if err == nil {
		t.Fatal("admitted")
	}
	if !errors.Is(err, relay.ErrUnavailable) {
		t.Fatal("refusal is not ErrUnavailable")
	}
	return relay.ReasonOf(err)
}
func budget() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), relay.LookupTimeout)
}

// The SDK shape cannot express an explicit false: it marshals the same as omitted.
func TestExplicitFalseIsNotExpressibleAfterDecode(t *testing.T) {
	b, err := json.Marshal(&tailcfg.Node{ID: 7, MachineAuthorized: false})
	if err != nil || strings.Contains(string(b), "MachineAuthorized") {
		t.Fatal("explicit false is now distinguishable; revisit evidence.go denial detection")
	}
	var n tailcfg.Node
	if json.Unmarshal([]byte(`{"ID":7,"MachineAuthorized":false}`), &n) != nil || n.MachineAuthorized {
		t.Fatal("decode")
	}
}

func TestRealControlPeerOmittedAuthAdmittedOnExactMatch(t *testing.T) {
	e := testEvidence(t)
	if !e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{realControlPeer(t, 7)}}) {
		t.Fatal("real-control peer killed evidence")
	}
	e.client = whoIs(func() *tailcfg.Node { return realControlPeer(t, 7) })
	l := lease(t, e, "100.64.0.7:41000")
	if !l.Peer.Authorized || l.Peer.StableID != "peer-7" || len(l.Peer.Tags) != 1 || l.Peer.Tags[0] != selection().phoneTag() || !l.Current() {
		t.Fatal("lease")
	}
	// Benign repeat of the same omitted shape keeps the lease.
	if !e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{realControlPeer(t, 7)}}) || !l.Current() {
		t.Fatal("benign omitted update revoked")
	}
}

func TestRealControlPeerMismatchDrops(t *testing.T) {
	for name, tc := range map[string]struct {
		change func(*tailcfg.Node)
		want   relay.Reason
	}{
		"key":        {func(p *tailcfg.Node) { p.Key = pub(70) }, relay.ReasonKeyMismatch},
		"stable":     {func(p *tailcfg.Node) { p.StableID = "other" }, relay.ReasonIDMismatch},
		"wrong tag":  {func(p *tailcfg.Node) { p.Tags = []string{"tag:zeroos-phone-srvzzzzzzzzzzzzzzzz"} }, relay.ReasonTagMismatch},
		"server tag": {func(p *tailcfg.Node) { p.Tags = []string{selection().serverTag()} }, relay.ReasonTagMismatch},
		"extra tag":  {func(p *tailcfg.Node) { p.Tags = append(p.Tags, "tag:extra") }, relay.ReasonTagMismatch},
		"no tag":     {func(p *tailcfg.Node) { p.Tags = nil }, relay.ReasonTagMismatch},
		"expiry":     {func(p *tailcfg.Node) { p.KeyExpiry = time.Now().Add(time.Hour) }, relay.ReasonPeerChanged},
		"expired":    {func(p *tailcfg.Node) { p.Expired = true }, relay.ReasonExpired},
		"past":       {func(p *tailcfg.Node) { p.KeyExpiry = time.Now().Add(-time.Second) }, relay.ReasonExpired},
		"zero key":   {func(p *tailcfg.Node) { p.Key = key.NodePublic{} }, relay.ReasonShape},
		"other node": {func(p *tailcfg.Node) { p.ID = 99; p.StableID = "peer-99"; p.Key = pub(99) }, relay.ReasonPeerMissing},
	} {
		t.Run(name, func(t *testing.T) {
			e := testEvidence(t)
			e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{realControlPeer(t, 7)}})
			e.client = whoIs(func() *tailcfg.Node { p := realControlPeer(t, 7); tc.change(p); return p })
			ctx, cancel := budget()
			defer cancel()
			_, err := e.Lookup(ctx, "x")
			if got := reasonOf(t, err); got != tc.want {
				t.Fatalf("reason %q want %q", got, tc.want)
			}
			if !e.Current() {
				t.Fatal("single refusal killed evidence")
			}
		})
	}
}

// Explicit unauthorized: a false seen after a true for the same node, on the
// bus or in WhoIs, drops with not-authorized and revokes leases.
func TestExplicitUnauthorizedDrops(t *testing.T) {
	authorized := func(t *testing.T) *tailcfg.Node { p := realControlPeer(t, 7); p.MachineAuthorized = true; return p }
	t.Run("bus true then false", func(t *testing.T) {
		e := testEvidence(t)
		e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{authorized(t)}})
		e.client = whoIs(func() *tailcfg.Node { return authorized(t) })
		l := lease(t, e, "x")
		if !e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{realControlPeer(t, 7)}}) || l.Current() || !closed(l.Invalidated) {
			t.Fatal("denial did not revoke")
		}
		for _, who := range []func() *tailcfg.Node{func() *tailcfg.Node { return realControlPeer(t, 7) }, func() *tailcfg.Node { return authorized(t) }} {
			e.client = whoIs(who)
			if _, err := e.Lookup(context.Background(), "x"); reasonOf(t, err) != relay.ReasonNotAuthorized {
				t.Fatal("denied peer admitted")
			}
		}
		// Latched across further omitted updates; only a positive update clears it.
		e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{realControlPeer(t, 7)}})
		if _, err := e.Lookup(context.Background(), "x"); reasonOf(t, err) != relay.ReasonNotAuthorized {
			t.Fatal("denial not latched")
		}
		e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{authorized(t)}})
		if l.Current() {
			t.Fatal("regrant revived old lease")
		}
		lease(t, e, "x")
	})
	t.Run("bus true then whois false", func(t *testing.T) {
		e := testEvidence(t)
		e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{authorized(t)}})
		e.client = whoIs(func() *tailcfg.Node { return realControlPeer(t, 7) })
		if _, err := e.Lookup(context.Background(), "x"); reasonOf(t, err) != relay.ReasonNotAuthorized {
			t.Fatal("whois denial admitted")
		}
	})
	t.Run("whois true latches", func(t *testing.T) {
		e := testEvidence(t)
		e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{realControlPeer(t, 7)}})
		e.client = whoIs(func() *tailcfg.Node { return authorized(t) })
		l := lease(t, e, "x")
		e.client = whoIs(func() *tailcfg.Node { return realControlPeer(t, 7) })
		if _, err := e.Lookup(context.Background(), "x"); reasonOf(t, err) != relay.ReasonNotAuthorized {
			t.Fatal("false after positive whois admitted")
		}
		if !e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{realControlPeer(t, 7)}}) || l.Current() {
			t.Fatal("bus false after positive whois kept lease")
		}
	})
	t.Run("baseline peer", func(t *testing.T) {
		// InitialStatus carries no auth field; a later false is not a transition,
		// so the omitted shape keeps working (H) for peers known at startup.
		e := testEvidence(t)
		p := node(2)
		p.MachineAuthorized = false
		e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{p}})
		e.client = whoIs(func() *tailcfg.Node { q := node(2); q.MachineAuthorized = false; return q })
		lease(t, e, "two")
	})
}

// K: WhoIs answers before the bus has the peer.
func TestWhoIsBeforePeerAdmittedWithinWait(t *testing.T) {
	for _, delay := range []time.Duration{0, 100 * time.Millisecond, 600 * time.Millisecond} {
		t.Run(delay.String(), func(t *testing.T) {
			e := testEvidence(t)
			var calls atomic.Int32
			first := make(chan struct{})
			e.client = &fakeClient{who: func(context.Context, string, string) (*apitype.WhoIsResponse, error) {
				if calls.Add(1) == 1 {
					close(first)
				}
				return &apitype.WhoIsResponse{Node: realControlPeer(t, 7)}, nil
			}}
			go func() {
				<-first
				time.Sleep(delay)
				e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{realControlPeer(t, 7)}})
			}()
			ctx, cancel := budget()
			defer cancel()
			begin := time.Now()
			l, err := e.Lookup(ctx, "100.64.0.7:41000")
			if err != nil {
				t.Fatalf("dropped: %v", relay.ReasonOf(err))
			}
			if !l.Current() || calls.Load() < 2 || time.Since(begin) > relay.PeerWait+200*time.Millisecond {
				t.Fatalf("calls=%d elapsed=%v", calls.Load(), time.Since(begin))
			}
		})
	}
}
func TestWhoIsBeforePeerDropsPeerMissingAfterWait(t *testing.T) {
	for name, appear := range map[string]time.Duration{"never": 0, "too late": relay.PeerWait + 150*time.Millisecond} {
		t.Run(name, func(t *testing.T) {
			e := testEvidence(t)
			e.client = whoIs(func() *tailcfg.Node { return realControlPeer(t, 7) })
			if appear > 0 {
				time.AfterFunc(appear, func() { e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{realControlPeer(t, 7)}}) })
			}
			ctx, cancel := budget()
			defer cancel()
			begin := time.Now()
			_, err := e.Lookup(ctx, "x")
			elapsed := time.Since(begin)
			if got := reasonOf(t, err); got != relay.ReasonPeerMissing {
				t.Fatalf("reason %q", got)
			}
			if elapsed < relay.PeerWait || elapsed > relay.LookupTimeout+100*time.Millisecond {
				t.Fatalf("elapsed %v", elapsed)
			}
		})
	}
}

// Unrelated netmap churn wakes the wait but cannot admit; attempts are bounded.
func TestPeerWaitChurnBoundedAndUnrelated(t *testing.T) {
	e := testEvidence(t)
	var calls atomic.Int32
	e.client = &fakeClient{who: func(context.Context, string, string) (*apitype.WhoIsResponse, error) {
		calls.Add(1)
		return &apitype.WhoIsResponse{Node: realControlPeer(t, 7)}, nil
	}}
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		for i := 10; ; i++ {
			select {
			case <-stop:
				return
			case <-time.After(20 * time.Millisecond):
				e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{node(i)}})
			}
		}
	}()
	ctx, cancel := budget()
	defer cancel()
	_, err := e.Lookup(ctx, "x")
	if r := reasonOf(t, err); r != relay.ReasonPeerMissing && r != relay.ReasonPeerChanged {
		t.Fatalf("reason %q", r)
	}
	if n := calls.Load(); n > maxLookupAttempts {
		t.Fatalf("whois calls %d", n)
	}
}

// A waiting lookup ends at once on evidence loss or caller cancellation.
func TestPeerWaitEndsOnLossAndCancel(t *testing.T) {
	for _, mode := range []string{"loss", "cancel"} {
		t.Run(mode, func(t *testing.T) {
			e := testEvidence(t)
			e.client = whoIs(func() *tailcfg.Node { return realControlPeer(t, 7) })
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			time.AfterFunc(50*time.Millisecond, func() {
				if mode == "loss" {
					e.invalidate()
				} else {
					cancel()
				}
			})
			begin := time.Now()
			_, err := e.Lookup(ctx, "x")
			reasonOf(t, err)
			if time.Since(begin) > 400*time.Millisecond {
				t.Fatal("wait not cut")
			}
		})
	}
}

// The peer arriving while WhoIs is in flight (revision change) is re-checked
// with a fresh WhoIs and admitted.
func TestPeerArrivingDuringWhoIsAdmittedByFreshWhoIs(t *testing.T) {
	e := testEvidence(t)
	var calls atomic.Int32
	e.client = &fakeClient{who: func(context.Context, string, string) (*apitype.WhoIsResponse, error) {
		if calls.Add(1) == 1 {
			e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{realControlPeer(t, 7)}})
		}
		return &apitype.WhoIsResponse{Node: realControlPeer(t, 7)}, nil
	}}
	ctx, cancel := budget()
	defer cancel()
	if _, err := e.Lookup(ctx, "x"); err != nil {
		t.Fatalf("dropped %q", relay.ReasonOf(err))
	}
	if calls.Load() != 2 {
		t.Fatalf("calls %d", calls.Load())
	}
}
