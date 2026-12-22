package adapter

import (
	"context"
	"net"
	"slices"
	"strings"
	"sync"
	"time"

	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
	relay "zeroos.invalid/p3-sidecar"
)

type identity struct {
	id                             tailcfg.NodeID
	stable                         string
	key                            key.NodePublic
	tags                           []string
	expires                        time.Time
	expired, authorized, authKnown bool
}
type entry struct {
	identity
	// 69169 B2/H. Real control may omit a peer's MachineAuthorized (tailcfg
	// json:",omitempty"); after decoding, omitted and an explicit false are the
	// same Go bool. So a peer is authorized by being present in the netmap with
	// the exact tuple and phone tag, and denial is detected as a transition:
	// positive latches once MachineAuthorized=true was seen for this node (bus
	// or WhoIs); denied latches when a later full update for the node is false.
	positive, denied bool
	invalid          chan struct{}
}
type evidence struct {
	mu            sync.Mutex
	selection     Selection
	client        Client
	peers         map[tailcfg.NodeID]*entry
	started, dead bool
	selfID        tailcfg.NodeID
	revision      uint64
	changed       chan struct{} // closed and replaced on every revision bump (B2/K wait)
	selfExpiry    time.Time
	selfTimer     *time.Timer
	lost, ready   chan struct{}
	ctx           context.Context
	cancel        context.CancelFunc
	slots         chan struct{}
	sources       map[string]int // in-flight lookups per source address (Security 69169 L3)
	workers       sync.WaitGroup
}

func newEvidence(s Selection) *evidence {
	ctx, cancel := context.WithCancel(context.Background())
	return &evidence{selection: s, peers: make(map[tailcfg.NodeID]*entry), lost: make(chan struct{}), ready: make(chan struct{}), changed: make(chan struct{}), ctx: ctx, cancel: cancel, slots: make(chan struct{}, relay.MaxLookups), sources: make(map[string]int)}
}
func (e *evidence) Lost() <-chan struct{} { return e.lost }
func live(t time.Time) bool               { return t.IsZero() || time.Now().Before(t) }
func (e *evidence) currentLocked() bool   { return e.started && !e.dead && live(e.selfExpiry) }
func (e *evidence) Current() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.started && !live(e.selfExpiry) {
		e.invalidateLocked()
	}
	return e.currentLocked()
}
func (e *evidence) invalidateLocked() {
	if e.dead {
		return
	}
	e.dead = true
	if e.selfTimer != nil {
		e.selfTimer.Stop()
	}
	for _, p := range e.peers {
		close(p.invalid)
	}
	clear(e.peers)
	close(e.lost)
	e.cancel()
}
func (e *evidence) invalidate() { e.mu.Lock(); defer e.mu.Unlock(); e.invalidateLocked() }
func (e *evidence) selfExpiryLocked(t time.Time) {
	e.selfExpiry = t
	if e.selfTimer != nil {
		e.selfTimer.Stop()
	}
	if !t.IsZero() {
		e.selfTimer = time.AfterFunc(time.Until(t), func() {
			e.mu.Lock()
			defer e.mu.Unlock()
			if !live(e.selfExpiry) {
				e.invalidateLocked()
			}
		})
	}
}
func validIdentity(p identity) bool {
	if p.id <= 0 || !validText(p.stable, 64) || p.key.IsZero() || len(p.tags) > 102 {
		return false
	}
	seen := make(map[string]bool, len(p.tags))
	for _, t := range p.tags {
		if !tagPattern.MatchString(t) || seen[t] {
			return false
		}
		seen[t] = true
	}
	return len(strings.Join(p.tags, ",")) <= 512
}
func fromStatus(p *ipnstate.PeerStatus) (identity, bool) {
	if p == nil {
		return identity{}, false
	}
	v := identity{id: p.NodeID, stable: string(p.ID), key: p.PublicKey, expired: p.Expired}
	if p.Tags != nil {
		v.tags = p.Tags.AsSlice()
	}
	if p.KeyExpiry != nil {
		v.expires = *p.KeyExpiry
	}
	if !validIdentity(v) {
		return identity{}, false
	}
	v.tags = append([]string(nil), v.tags...)
	return v, true
}
func fromNode(p *tailcfg.Node) (identity, bool) {
	if p == nil {
		return identity{}, false
	}
	v := identity{id: p.ID, stable: string(p.StableID), key: p.Key, tags: p.Tags, expires: p.KeyExpiry, expired: p.Expired, authorized: p.MachineAuthorized, authKnown: true}
	if !validIdentity(v) {
		return identity{}, false
	}
	v.tags = append([]string(nil), v.tags...)
	return v, true
}
func sameTuple(a, b identity) bool {
	return a.id == b.id && a.stable == b.stable && a.key == b.key && slices.Equal(a.tags, b.tags) && a.expires.Equal(b.expires) && a.expired == b.expired
}

// bumpLocked records a peer-set change and wakes lookups waiting for a peer.
func (e *evidence) bumpLocked() {
	e.revision++
	close(e.changed)
	e.changed = make(chan struct{})
}
func (e *evidence) selfValid(p identity) bool {
	return p.stable == e.selection.SelfStableID && p.key == e.selection.SelfKey && len(p.tags) == 1 && p.tags[0] == e.selection.serverTag() && !p.expired && live(p.expires) && (!p.authKnown || p.authorized)
}
func (e *evidence) uniqueLocked(p identity) bool {
	if p.stable == e.selection.SelfStableID || p.key == e.selection.SelfKey {
		return false
	}
	for id, old := range e.peers {
		if id != p.id && (old.stable == p.stable || old.key == p.key) {
			return false
		}
	}
	return true
}

// apply consumes one typed SDK notification synchronously. No profiles, host
// metadata, policy data or decoder objects are retained. Any gap is terminal.
func (e *evidence) apply(n *ipn.Notify) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	refuse := func() bool { e.invalidateLocked(); return false }
	if e.dead || n == nil {
		return refuse()
	}
	// PeerChangedPatch is never requested (WatchMask has no NotifyPeerPatches);
	// a non-empty patch stays fail-closed. Re-check this branch whenever the
	// pinned tailscale.com SDK version moves.
	if n.ErrMessage != nil || n.State != nil && *n.State != ipn.Running || n.BrowseToURL != nil && *n.BrowseToURL != "" || len(n.PeerChangedPatch) > 0 {
		return refuse()
	}
	if len(n.PeersChanged)+len(n.PeersRemoved) > MaxPeers {
		return refuse()
	}
	if !e.started {
		s := n.InitialStatus
		if s == nil || !validText(n.SessionID, 128) || n.State == nil || *n.State != ipn.Running || s.BackendState != "Running" || !s.HaveNodeKey || s.AuthURL != "" || s.CurrentTailnet == nil || string(s.CurrentTailnet.StableID) != e.selection.TailnetID || len(s.Peer) > MaxPeers || n.SelfChange != nil || len(n.PeersChanged)+len(n.PeersRemoved) > 0 {
			return refuse()
		}
		self, ok := fromStatus(s.Self)
		if !ok || !e.selfValid(self) {
			return refuse()
		}
		for k, p := range s.Peer {
			v, ok := fromStatus(p)
			if !ok || k != v.key || v.id == self.id || e.peers[v.id] != nil || !e.uniqueLocked(v) {
				return refuse()
			}
			e.peers[v.id] = &entry{identity: v, invalid: make(chan struct{})}
		}
		e.started = true
		e.selfID = self.id
		e.selfExpiryLocked(self.expires)
		close(e.ready)
		return true
	}
	if n.InitialStatus != nil || n.SessionID != "" {
		return refuse()
	}
	if n.SelfChange != nil {
		self, ok := fromNode(n.SelfChange)
		if !ok || self.id != e.selfID || !e.selfValid(self) {
			return refuse()
		}
		e.selfExpiryLocked(self.expires)
	}
	seen := make(map[tailcfg.NodeID]bool, len(n.PeersRemoved)+len(n.PeersChanged))
	for _, id := range n.PeersRemoved {
		p := e.peers[id]
		if p == nil || seen[id] {
			return refuse()
		}
		seen[id] = true
		close(p.invalid)
		delete(e.peers, id)
		e.bumpLocked()
	}
	for _, node := range n.PeersChanged {
		p, ok := fromNode(node)
		if !ok || p.id == e.selfID || seen[p.id] || !e.uniqueLocked(p) {
			return refuse()
		}
		seen[p.id] = true
		old := e.peers[p.id]
		next := &entry{identity: p, positive: p.authorized, invalid: make(chan struct{})}
		if old != nil {
			// A false after a seen true is a denial; it stays latched until a
			// positive update for the same node (B2/H).
			next.denied = !p.authorized && (old.denied || old.positive)
			next.positive = next.positive || next.denied
			if sameTuple(old.identity, p) && next.denied == old.denied {
				old.identity, old.positive = p, old.positive || p.authorized
				continue
			}
			close(old.invalid)
		} else if len(e.peers) >= MaxPeers {
			return refuse()
		}
		e.peers[p.id] = next
		e.bumpLocked()
	}
	return true
}

// MaxLookupsPerSource caps in-flight lookups from one source address (the
// phone's tailnet IP; the port is ignored) so one node in evidence lag or tuple
// churn holds at most 2 of the relay.MaxLookups global slots (Security 69169 L3).
const MaxLookupsPerSource = 2

// sourceKey is the host part of addr; an unparsable addr is its own key.
func sourceKey(addr string) string {
	if host, _, err := net.SplitHostPort(addr); err == nil {
		return host
	}
	return addr
}

// maxLookupAttempts bounds WhoIs calls per lookup (B2/K re-checks).
const maxLookupAttempts = 4

func refusal(r relay.Reason) (relay.Lease, error) { return relay.Lease{}, relay.Refuse(r) }

// Lookup admits a phone only from a WhoIs answer taken while the netmap
// evidence revision did not change, with an exact id/stable/key/tags/expiry
// match to the netmap entry and exactly the service phone tag (B2). If the
// WhoIs node is not yet in the evidence, or the evidence changed during the
// WhoIs, it waits for the next netmap change (at most relay.PeerWait after the
// first WhoIs, inside the caller's budget) and repeats the whole check with a
// fresh WhoIs. It never admits from a stale WhoIs answer.
func (e *evidence) Lookup(ctx context.Context, addr string) (relay.Lease, error) {
	e.mu.Lock()
	if !e.currentLocked() {
		e.mu.Unlock()
		return refusal(relay.ReasonUnavailable)
	}
	source := sourceKey(addr)
	if e.sources[source] >= MaxLookupsPerSource {
		e.mu.Unlock()
		return refusal(relay.ReasonCapacity)
	}
	select {
	case e.slots <- struct{}{}:
	default:
		e.mu.Unlock()
		return refusal(relay.ReasonCapacity)
	}
	e.sources[source]++
	// Add and invalidate are serialized; shutdown can safely Wait after invalidation.
	e.workers.Add(1)
	e.mu.Unlock()
	defer func() {
		e.mu.Lock()
		if e.sources[source]--; e.sources[source] <= 0 {
			delete(e.sources, source)
		}
		e.mu.Unlock()
		<-e.slots
		e.workers.Done()
	}()
	var waitUntil time.Time
	reason := relay.ReasonPeerMissing
	for attempt := 0; attempt < maxLookupAttempts; attempt++ {
		e.mu.Lock()
		if !e.currentLocked() {
			e.mu.Unlock()
			return refusal(relay.ReasonUnavailable)
		}
		revision := e.revision
		e.mu.Unlock()
		p, r := e.whois(ctx, addr)
		if r != "" {
			return refusal(r)
		}
		if waitUntil.IsZero() {
			waitUntil = time.Now().Add(relay.PeerWait)
		}
		e.mu.Lock()
		lease, r, retry := e.admitLocked(p, revision)
		if !retry {
			e.mu.Unlock()
			if r != "" {
				return refusal(r)
			}
			return lease, nil
		}
		reason = r
		changedNow, changed := e.revision != revision, e.changed
		e.mu.Unlock()
		if changedNow {
			if !time.Now().Before(waitUntil) {
				break
			}
			continue
		}
		if !e.waitChange(ctx, changed, waitUntil) {
			break
		}
	}
	if ctx.Err() != nil && reason != relay.ReasonPeerMissing {
		return refusal(relay.ReasonTimeout)
	}
	return refusal(reason)
}

// waitChange waits for the next evidence change. False on deadline, caller
// cancellation or evidence loss.
func (e *evidence) waitChange(ctx context.Context, changed <-chan struct{}, until time.Time) bool {
	d := time.Until(until)
	if d <= 0 {
		return false
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-changed:
		return true
	case <-t.C:
	case <-ctx.Done():
	case <-e.ctx.Done():
	}
	return false
}

// whois is one bounded WhoIs plus the checks that need no netmap entry.
func (e *evidence) whois(ctx context.Context, addr string) (identity, relay.Reason) {
	callCtx, cancel := context.WithTimeout(ctx, relay.OperationTimeout)
	defer cancel()
	stop := context.AfterFunc(e.ctx, cancel)
	defer stop()
	res, err := e.client.WhoIsProto(callCtx, "tcp", addr)
	if err != nil || callCtx.Err() != nil || res == nil {
		if callCtx.Err() != nil && e.ctx.Err() == nil {
			return identity{}, relay.ReasonTimeout
		}
		return identity{}, relay.ReasonWhoIs
	}
	p, ok := fromNode(res.Node)
	switch {
	case !ok:
		return identity{}, relay.ReasonShape
	case p.expired || !live(p.expires):
		return identity{}, relay.ReasonExpired
	case len(p.tags) != 1 || p.tags[0] != e.selection.phoneTag():
		return identity{}, relay.ReasonTagMismatch
	}
	return p, ""
}

// admitLocked is THE phone authorization decision (69169 B2). retry=true asks
// Lookup for a fresh WhoIs after the next netmap change.
func (e *evidence) admitLocked(p identity, revision uint64) (relay.Lease, relay.Reason, bool) {
	if !e.currentLocked() {
		return relay.Lease{}, relay.ReasonUnavailable, false
	}
	if e.revision != revision {
		return relay.Lease{}, relay.ReasonPeerChanged, true
	}
	old := e.peers[p.id]
	switch {
	case old == nil:
		return relay.Lease{}, relay.ReasonPeerMissing, true
	case old.denied:
		return relay.Lease{}, relay.ReasonNotAuthorized, false
	case old.positive && !p.authorized:
		// Explicit denial seen in WhoIs (a false after a seen true). Latch it
		// exactly like a bus denial (Security 69169 L1): a new denied entry
		// incarnation, the old one's leases revoked, waiters woken.
		next := &entry{identity: old.identity, positive: true, denied: true, invalid: make(chan struct{})}
		close(old.invalid)
		e.peers[p.id] = next
		e.bumpLocked()
		return relay.Lease{}, relay.ReasonNotAuthorized, false
	case old.key != p.key:
		return relay.Lease{}, relay.ReasonKeyMismatch, false
	case old.stable != p.stable:
		return relay.Lease{}, relay.ReasonIDMismatch, false
	case !slices.Equal(old.tags, p.tags):
		return relay.Lease{}, relay.ReasonTagMismatch, false
	case !sameTuple(old.identity, p):
		return relay.Lease{}, relay.ReasonPeerChanged, false
	}
	if p.authorized {
		old.positive = true
	}
	// Capture the entry incarnation, not just equal IDs. Removal/readdition can
	// never make this lease current again. The global epoch is terminal.
	current := func() bool {
		e.mu.Lock()
		defer e.mu.Unlock()
		return e.currentLocked() && e.peers[p.id] == old && !old.expired && live(old.expires) && !old.denied
	}
	return relay.Lease{Peer: relay.Peer{StableID: p.stable, NodeKey: p.key.String(), Tags: append([]string(nil), p.tags...), Authorized: true, ExpiresAt: p.expires}, Current: current, Invalidated: old.invalid}, "", false
}
