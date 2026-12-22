package adapter

import (
	"context"
	"fmt"
	"sync"
	"testing"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/ipn"
	"tailscale.com/tailcfg"
	relay "zeroos.invalid/p3-sidecar"
)

// Security 69169 L1/L5(b): a denial seen only in WhoIs (true, then false) latches
// like a bus denial and revokes leases already issued for that node.
func TestWhoIsDenialLatchesAndRevokesLeases(t *testing.T) {
	authorized := func() *tailcfg.Node { p := realControlPeer(t, 7); p.MachineAuthorized = true; return p }
	e := testEvidence(t)
	e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{authorized()}})
	e.client = whoIs(authorized)
	l := lease(t, e, "100.64.0.7:41000")
	e.client = whoIs(func() *tailcfg.Node { return realControlPeer(t, 7) })
	if _, err := e.Lookup(context.Background(), "100.64.0.7:41001"); reasonOf(t, err) != relay.ReasonNotAuthorized {
		t.Fatal("whois denial admitted")
	}
	if l.Current() || !closed(l.Invalidated) {
		t.Fatal("whois denial left the existing lease current")
	}
	// Latched: a WhoIs true again does not admit; an omitted bus repeat keeps it.
	e.client = whoIs(authorized)
	if _, err := e.Lookup(context.Background(), "x"); reasonOf(t, err) != relay.ReasonNotAuthorized {
		t.Fatal("whois true cleared the latch")
	}
	e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{realControlPeer(t, 7)}})
	if _, err := e.Lookup(context.Background(), "x"); reasonOf(t, err) != relay.ReasonNotAuthorized {
		t.Fatal("omitted bus update cleared the latch")
	}
	if !e.Current() {
		t.Fatal("denial killed evidence")
	}
	// Only a positive bus update clears it, and never revives the old lease.
	e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{authorized()}})
	if l.Current() {
		t.Fatal("regrant revived old lease")
	}
	lease(t, e, "x")
}

// Security 69169 L2/L5(a): remove then re-add (omitted auth) is a new entry. The
// network-layer denial memory is gone by design (documented in INVARIANTS):
// the re-added node is admitted with a NEW lease; the old lease never revives.
func TestRemoveThenReAddIsFreshEntry(t *testing.T) {
	authorized := func() *tailcfg.Node { p := realControlPeer(t, 7); p.MachineAuthorized = true; return p }
	e := testEvidence(t)
	e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{authorized()}})
	e.client = whoIs(authorized)
	l := lease(t, e, "x")
	e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{realControlPeer(t, 7)}}) // denial latched
	if l.Current() {
		t.Fatal("denial kept lease")
	}
	if !e.apply(&ipn.Notify{PeersRemoved: []tailcfg.NodeID{7}}) {
		t.Fatal("remove killed evidence")
	}
	e.client = whoIs(func() *tailcfg.Node { return realControlPeer(t, 7) })
	if _, err := e.Lookup(context.Background(), "x"); reasonOf(t, err) != relay.ReasonPeerMissing {
		t.Fatal("removed node not refused as peer-missing")
	}
	if !e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{realControlPeer(t, 7)}}) {
		t.Fatal("re-add killed evidence")
	}
	n := lease(t, e, "x")
	if l.Current() || !n.Current() {
		t.Fatal("re-add must admit a new lease and never revive the old one")
	}
}

// Security 69169 L3: one source address holds at most 2 of the 8 lookup slots;
// another source still gets a slot; slots and the per-source count are released.
func TestLookupPerSourceCap(t *testing.T) {
	e := testEvidence(t)
	entered := make(chan struct{}, relay.MaxLookups)
	e.client = &fakeClient{who: func(ctx context.Context, _, _ string) (*apitype.WhoIsResponse, error) {
		entered <- struct{}{}
		<-ctx.Done()
		return nil, ctx.Err()
	}}
	var wg sync.WaitGroup
	for i := 0; i < MaxLookupsPerSource; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); e.Lookup(context.Background(), fmt.Sprintf("100.64.0.7:%d", 41000+i)) }()
	}
	for i := 0; i < MaxLookupsPerSource; i++ {
		wait(t, entered)
	}
	if _, err := e.Lookup(context.Background(), "100.64.0.7:41999"); reasonOf(t, err) != relay.ReasonCapacity {
		t.Fatal("third lookup from one source not refused with capacity")
	}
	wg.Add(1)
	go func() { defer wg.Done(); e.Lookup(context.Background(), "100.64.0.8:41000") }()
	wait(t, entered)
	e.invalidate()
	wg.Wait()
	e.mu.Lock()
	defer e.mu.Unlock()
	if len(e.slots) != 0 || len(e.sources) != 0 {
		t.Fatal("lookup state retained")
	}
}
