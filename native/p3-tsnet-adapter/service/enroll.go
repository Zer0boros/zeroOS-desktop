//go:build darwin

package service

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"sync/atomic"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"time"
	adapter "zeroos.invalid/p3-tsnet-adapter"
)

const EnrollmentTimeout = 60 * time.Second

// This deliberately has no listener/dial/up capability.
type EnrollmentRuntime interface {
	Start() error
	Watch(context.Context) (adapter.Watch, error)
	Status(context.Context) (*ipnstate.Status, error)
	Close() error
}
type EnrollmentFactory func(EnrollmentConfig, ipn.StateStore) (EnrollmentRuntime, error)
type EnrollmentRunner struct {
	factory EnrollmentFactory
	ran     atomic.Bool
}

func NewEnrollmentRunner(f EnrollmentFactory) *EnrollmentRunner { return &EnrollmentRunner{factory: f} }

type EnrollmentNode struct {
	TailnetID  string `json:"tailnetId"`
	StableID   string `json:"selfStableId"`
	Key        string `json:"selfKey"`
	Hostname   string `json:"hostname"`
	ControlURL string `json:"controlUrl"`
}
type EnrollmentResult struct {
	Schema      int               `json:"schema"`
	Node        EnrollmentNode    `json:"node"`
	Reservation EnrollmentReceipt `json:"reservation"`
}

func enrollmentSelection(c EnrollmentConfig, s *ipnstate.Status) (Config, EnrollmentNode, error) {
	var empty Config
	var node EnrollmentNode
	if s == nil || s.BackendState != "Running" || !s.HaveNodeKey || s.AuthURL != "" || s.CurrentTailnet == nil || string(s.CurrentTailnet.StableID) != c.TailnetID || s.Self == nil {
		return empty, node, adapter.ErrUnavailable
	}
	p := s.Self
	if p.NodeID <= 0 || !plain(string(p.ID), 64) || p.PublicKey.IsZero() || p.Expired || p.KeyExpiry != nil && !p.KeyExpiry.IsZero() && !time.Now().Before(*p.KeyExpiry) || p.HostName != c.Hostname || p.Tags == nil || p.Tags.Len() != 1 || p.Tags.At(0) != "tag:zeroos-server-"+c.ServiceID {
		return empty, node, adapter.ErrUnavailable
	}
	key, _ := p.PublicKey.MarshalText()
	node = EnrollmentNode{c.TailnetID, string(p.ID), string(key), c.Hostname, HostedControlURL}
	selected := Config{Selection: adapter.Selection{ServiceID: c.ServiceID, TailnetID: c.TailnetID, SelfStableID: node.StableID, SelfKey: p.PublicKey, UnixPath: "/private/tmp/p3-enrollment-unused.sock"}, Directory: c.Directory, Hostname: c.Hostname, ControlURL: HostedControlURL}
	return selected, node, nil
}
func observeEnrollment(ctx context.Context, c EnrollmentConfig, r EnrollmentRuntime) (Config, EnrollmentNode, error) {
	var selected Config
	var node EnrollmentNode
	watch, e := r.Watch(ctx)
	if e != nil || watch == nil {
		return selected, node, adapter.ErrUnavailable
	}
	// Close only after Next/context-bearing observation has settled.
	var result error = adapter.ErrUnavailable
	for ctx.Err() == nil {
		n, err := watch.Next()
		if err != nil || n == nil || n.ErrMessage != nil || n.BrowseToURL != nil && *n.BrowseToURL != "" || n.InitialStatus != nil && n.InitialStatus.AuthURL != "" {
			break
		}
		if n.SelfChange != nil && (!n.SelfChange.MachineAuthorized || n.SelfChange.Expired || !n.SelfChange.KeyExpiry.IsZero() && !time.Now().Before(n.SelfChange.KeyExpiry)) {
			break
		}
		if n.State != nil && *n.State != ipn.Running && *n.State != ipn.Starting && *n.State != ipn.NeedsLogin && *n.State != ipn.NeedsMachineAuth {
			break
		}
		if n.State == nil || *n.State != ipn.Running {
			continue
		}
		status, err := r.Status(ctx)
		if err != nil || ctx.Err() != nil {
			break
		}
		selected, node, result = enrollmentSelection(c, status)
		if result == nil && n.SelfChange != nil && (string(n.SelfChange.StableID) != node.StableID || n.SelfChange.Key != selected.Selection.SelfKey || len(n.SelfChange.Tags) != 1 || n.SelfChange.Tags[0] != "tag:zeroos-server-"+c.ServiceID) {
			result = adapter.ErrUnavailable
		}
		break
	}
	if watch.Close() != nil {
		return Config{}, EnrollmentNode{}, adapter.ErrRetirement
	}
	if ctx.Err() != nil {
		return Config{}, EnrollmentNode{}, adapter.ErrUnavailable
	}
	return selected, node, result
}
func enrollmentSavedHostname(s ipn.StateStore, expected string) bool {
	current, e := s.ReadState(ipn.CurrentProfileStateKey)
	if e != nil {
		return false
	}
	raw, e := s.ReadState(ipn.StateKey(current))
	prefs := ipn.NewPrefs()
	return e == nil && ipn.PrefsFromBytes(raw, prefs) == nil && prefs.Hostname == expected
}

// Run consumes one bounded request on the owned private channel. A failed attempt
// never deletes the reservation/state. Uncertain Close retains the guard to death.
func (r *EnrollmentRunner) Run(ctx context.Context, parent net.Conn) error {
	if !r.ran.CompareAndSwap(false, true) || parent == nil || r.factory == nil {
		return adapter.ErrUnavailable
	}
	defer parent.Close()
	ctx, cancel := context.WithTimeout(ctx, EnrollmentTimeout)
	defer cancel()
	stop := context.AfterFunc(ctx, func() { parent.Close() })
	defer stop()
	if parent.SetReadDeadline(time.Now().Add(StartupTimeout)) != nil {
		return adapter.ErrUnavailable
	}
	c, e := DecodeEnrollment(parent)
	if e != nil || ctx.Err() != nil {
		return adapter.ErrUnavailable
	}
	if parent.SetReadDeadline(time.Time{}) != nil {
		return adapter.ErrUnavailable
	}
	monitor := make(chan struct{})
	go func() { defer close(monitor); var extra [1]byte; _, _ = parent.Read(extra[:]); cancel() }()
	defer func() { parent.Close(); <-monitor }()
	custody, e := openEnrollmentCustody(c)
	if e != nil {
		return adapter.ErrUnavailable
	}
	defer custody.close()
	clean := true
	defer func() {
		if clean {
			custody.guard.held.release()
		}
	}()
	if custody.current() != nil || ctx.Err() != nil {
		return adapter.ErrUnavailable
	}
	runtime, e := r.factory(c, custody.guard.held.store)
	if e != nil || runtime == nil {
		return adapter.ErrUnavailable
	}
	if custody.current() != nil || ctx.Err() != nil {
		return adapter.ErrUnavailable
	}
	// Start has no cancellation API. Parent retirement bounds a stuck process;
	// this owner never calls Close concurrently with Start.
	startErr := runtime.Start()
	var selected Config
	var node EnrollmentNode
	result := error(adapter.ErrUnavailable)
	if startErr == nil && ctx.Err() == nil && custody.current() == nil {
		selected, node, result = observeEnrollment(ctx, c, runtime)
	}
	if runtime.Close() != nil {
		clean = false
		return adapter.ErrRetirement
	}
	if result != nil || ctx.Err() != nil || custody.current() != nil {
		return adapter.ErrUnavailable
	}
	saved, e := readStateSnapshotHeld(selected, custody.guard)
	if e != nil || checkStateSnapshot(selected, saved) != nil {
		return adapter.ErrUnavailable
	}
	store, e := newSnapshotStore(saved.name, saved.raw)
	if e != nil || !enrollmentSavedHostname(store, c.Hostname) || custody.current() != nil || ctx.Err() != nil {
		return adapter.ErrUnavailable
	}
	response, e := json.Marshal(EnrollmentResult{1, node, custody.reservation.receipt()})
	if e != nil || len(response)+1 > EnrollmentResponseLimit {
		return adapter.ErrUnavailable
	}
	deadline, ok := ctx.Deadline()
	if !ok || parent.SetWriteDeadline(deadline) != nil {
		return adapter.ErrUnavailable
	}
	if n, e := io.WriteString(parent, string(response)+"\n"); e != nil || n != len(response)+1 {
		return adapter.ErrUnavailable
	}
	return nil
}
