package relay

import (
	"context"
	"crypto/rand"
	"io"
	"net"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	MaxRelays        = 32
	MaxLookups       = 8
	AdmissionTimeout = 1500 * time.Millisecond
	OperationTimeout = 500 * time.Millisecond
	// PeerWait (69169 B2/K) bounds how long one lookup may wait for a WhoIs
	// node to appear in the netmap evidence. LookupTimeout is the whole lookup
	// budget (one WhoIs plus the wait); it stays inside AdmissionTimeout.
	PeerWait      = 750 * time.Millisecond
	LookupTimeout = OperationTimeout + PeerWait
	BufferBytes   = 16 * 1024
	// Outer bound for quiet Personal replies: server145s < client150s < proxy155s.
	// Each direction remains independently bounded; HTTP keep-alive is shorter.
	ReadIdleTimeout = 160 * time.Second
	WriteTimeout    = 5 * time.Second
)

// Lease belongs to the trusted evidence owner. Current must compare its captured
// generation/tuple to current evidence; Invalidated closes on any loss of that
// binding, including revoke/regrant. Neither callback nor channel may be nil.
type Lease struct {
	Peer        Peer
	Current     func() bool
	Invalidated <-chan struct{}
}

// Evidence owns self/watch certainty and per-peer observations. Global uncertainty
// must synchronously make Current false and close Lost. Lookup must honor context.
// The core never accepts evidence from HTTP, H1, addresses supplied by a request,
// or a parsed identity object.
type Evidence interface {
	Current() bool
	Lost() <-chan struct{}
	Lookup(context.Context, string) (Lease, error)
}

// Config is construction-only. Dial opens its own fixed UNIX destination and
// must honor context; it must not adopt/pass a connected descriptor. Listener and
// net.Conn Close must unblock IO. Random is nil for crypto/rand; a supplied
// reader is trusted bounded test/composition code, not peer-controlled input.
type Config struct {
	ServiceID string
	UnixPath  string
	Listener  net.Listener
	Evidence  Evidence
	Dial      func(context.Context, string, string) (net.Conn, error)
	Random    io.Reader
	// Drop (69169 B1) is optional trusted composition. It receives one fixed
	// Reason per refused connection, never peer data. It must not block.
	Drop func(Reason)
}

type Engine struct {
	cfg      Config
	lost     <-chan struct{}
	mu       sync.Mutex
	state    uint8 // idle, serving, stopping
	ctx      context.Context
	cancel   context.CancelFunc
	slots    map[*connection]struct{}
	lookups  chan struct{}
	workers  sync.WaitGroup
	done     chan struct{}
	randomMu sync.Mutex
}
type connection struct {
	mu     sync.Mutex
	remote net.Conn
	local  net.Conn
	closed bool
	cancel context.CancelFunc
}

func New(c Config) (*Engine, error) {
	if !servicePattern.MatchString(c.ServiceID) || !filepath.IsAbs(c.UnixPath) ||
		filepath.Clean(c.UnixPath) != c.UnixPath || len(c.UnixPath) > 103 || strings.ContainsRune(c.UnixPath, 0) ||
		c.Listener == nil || c.Evidence == nil || c.Evidence.Lost() == nil || c.Dial == nil {
		return nil, ErrUnavailable
	}
	if c.Random == nil {
		c.Random = rand.Reader
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Engine{cfg: c, ctx: ctx, cancel: cancel, lost: c.Evidence.Lost(), slots: make(map[*connection]struct{}), lookups: make(chan struct{}, MaxLookups), done: make(chan struct{})}, nil
}
func (r *connection) close() {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	r.closed = true
	local := r.local
	r.mu.Unlock()
	r.cancel()
	r.remote.Close()
	if local != nil {
		local.Close()
	}
}
func (r *connection) install(local net.Conn) bool {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		local.Close()
		return false
	}
	r.local = local
	r.mu.Unlock()
	return true
}
func closed(ch <-chan struct{}) bool {
	select {
	case <-ch:
		return true
	default:
		return false
	}
}
func (e *Engine) current() bool {
	if closed(e.ctx.Done()) {
		return false
	}
	if !e.cfg.Evidence.Current() || closed(e.lost) {
		e.stop()
		return false
	}
	return true
}
func (e *Engine) stop() {
	e.mu.Lock()
	wasIdle := e.state == 0
	if e.state == 2 {
		e.mu.Unlock()
		return
	}
	e.state = 2
	items := make([]*connection, 0, len(e.slots))
	for r := range e.slots {
		items = append(items, r)
	}
	e.mu.Unlock()
	e.cancel()
	e.cfg.Listener.Close()
	for _, r := range items {
		r.close()
	}
	if wasIdle {
		close(e.done)
	}
}

// Stop revokes first, then waits for actual settlement. A context error is not a
// clean-stop receipt and does not release still-running provider work.
func (e *Engine) Stop(ctx context.Context) error {
	e.stop()
	select {
	case <-e.done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// drop reports one allowlisted reason. Stops and shutdown are not drops.
func (e *Engine) drop(r Reason) {
	if e.cfg.Drop == nil || closed(e.ctx.Done()) || !ValidReason(r) {
		return
	}
	e.cfg.Drop(r)
}
func (e *Engine) Counts() (relays, lookups int) {
	e.mu.Lock()
	defer e.mu.Unlock()
	return len(e.slots), len(e.lookups)
}

// Serve is terminal and single-use. It owns Listener after this call (or Stop).
func (e *Engine) Serve(ctx context.Context) error {
	e.mu.Lock()
	if e.state != 0 {
		e.mu.Unlock()
		return ErrUnavailable
	}
	e.state = 1
	e.mu.Unlock()
	stopParent := context.AfterFunc(ctx, e.stop)
	defer stopParent()
	e.workers.Add(1)
	go func() {
		defer e.workers.Done()
		select {
		case <-e.lost:
			e.stop()
		case <-e.ctx.Done():
		}
	}()
	defer func() { e.stop(); e.workers.Wait(); close(e.done) }()
	for e.current() {
		remote, err := e.cfg.Listener.Accept()
		if err != nil {
			return ErrUnavailable
		}
		e.mu.Lock()
		if e.state != 1 || len(e.slots) >= MaxRelays {
			serving := e.state == 1
			e.mu.Unlock()
			remote.Close()
			if serving {
				e.drop(ReasonCapacity)
			}
			continue
		}
		relayCtx, cancel := context.WithCancel(e.ctx)
		r := &connection{remote: remote, cancel: cancel}
		e.slots[r] = struct{}{}
		e.workers.Add(1)
		e.mu.Unlock()
		go func() {
			defer e.workers.Done()
			defer func() { r.close(); e.mu.Lock(); delete(e.slots, r); e.mu.Unlock() }()
			e.handle(relayCtx, r)
		}()
	}
	return ErrUnavailable
}
func (e *Engine) handle(ctx context.Context, r *connection) {
	admit, cancel := context.WithTimeout(ctx, AdmissionTimeout)
	cancelOnDeadline := context.AfterFunc(admit, r.close)
	defer func() { cancelOnDeadline(); cancel() }()
	// B1: exactly one fixed reason per connection refused before hand-off.
	var reason Reason
	defer func() {
		if reason != "" {
			e.drop(reason)
		}
	}()
	select {
	case e.lookups <- struct{}{}:
	default:
		reason = ReasonCapacity
		return
	}
	op, opCancel := context.WithTimeout(admit, LookupTimeout)
	lease, err := e.cfg.Evidence.Lookup(op, r.remote.RemoteAddr().String())
	timedOut := op.Err() != nil
	opCancel()
	<-e.lookups
	if err != nil || timedOut || admit.Err() != nil || !e.current() {
		switch {
		case err != nil && ReasonOf(err) != ReasonUnavailable:
			reason = ReasonOf(err)
		case timedOut || admit.Err() != nil:
			reason = ReasonTimeout
		default:
			reason = ReasonUnavailable
		}
		return
	}
	p := lease.Peer
	if lease.Current == nil || lease.Invalidated == nil || !p.Authorized || !validHeaderPeer(p) ||
		len(p.Tags) != 1 || p.Tags[0] != "tag:zeroos-phone-"+e.cfg.ServiceID {
		switch {
		case lease.Current != nil && lease.Invalidated != nil && !p.Authorized:
			reason = ReasonNotAuthorized
		case lease.Current != nil && lease.Invalidated != nil && validHeaderPeer(p):
			reason = ReasonTagMismatch
		default:
			reason = ReasonLease
		}
		return
	}
	p.Tags = append([]string(nil), p.Tags...)
	valid := func() bool {
		return ctx.Err() == nil && e.current() && lease.Current() && !closed(lease.Invalidated) &&
			(p.ExpiresAt.IsZero() || time.Now().Before(p.ExpiresAt))
	}
	if !valid() {
		reason = ReasonLease
		return
	}
	watched := make(chan struct{})
	go func() {
		defer close(watched)
		select {
		case <-lease.Invalidated:
			r.close()
		case <-ctx.Done():
		}
	}()
	defer func() { r.close(); <-watched }()
	var expiry *time.Timer
	if !p.ExpiresAt.IsZero() {
		expiry = time.AfterFunc(time.Until(p.ExpiresAt), r.close)
		defer expiry.Stop()
	}
	var id [16]byte
	e.randomMu.Lock()
	_, err = io.ReadFull(e.cfg.Random, id[:])
	e.randomMu.Unlock()
	if err != nil || !valid() || admit.Err() != nil {
		reason = refusedAt(err != nil, admit, ReasonInternal)
		return
	}
	frame, err := EncodeHeader(id, p)
	if err != nil {
		reason = ReasonInternal
		return
	}
	op, opCancel = context.WithTimeout(admit, OperationTimeout)
	local, err := e.cfg.Dial(op, "unix", e.cfg.UnixPath)
	timedOut = op.Err() != nil
	opCancel()
	if err != nil || timedOut {
		if local != nil {
			local.Close()
		}
		reason = ReasonDial
		return
	}
	if local == nil || !r.install(local) {
		reason = ReasonDial
		return
	}
	if !valid() || admit.Err() != nil {
		reason = refusedAt(false, admit, ReasonLease)
		return
	}
	until := time.Now().Add(OperationTimeout)
	if end, ok := admit.Deadline(); ok && end.Before(until) {
		until = end
	}
	if werr := write(local, frame, until, valid); werr != nil || !valid() || admit.Err() != nil {
		reason = refusedAt(werr != nil && valid(), admit, ReasonDial)
		return
	}
	// Transfer owns its deadlines now; do not let admission cancellation close it.
	if !cancelOnDeadline() {
		reason = ReasonTimeout
		return
	}
	cancel()
	if local.SetDeadline(time.Time{}) != nil {
		return
	}
	result := make(chan error, 2)
	go func() { result <- copyStream(local, r.remote, valid) }()
	go func() { result <- copyStream(r.remote, local, valid) }()
	<-result
	r.close()
	<-result
}

// refusedAt picks the reason for a late refusal: the step's own failure, else
// the admission deadline, else a lease that stopped being valid.
func refusedAt(stepFailed bool, admit context.Context, step Reason) Reason {
	switch {
	case stepFailed:
		return step
	case admit.Err() != nil:
		return ReasonTimeout
	case step == ReasonDial || step == ReasonInternal:
		return ReasonLease
	}
	return step
}
func write(dst net.Conn, bytes []byte, until time.Time, valid func() bool) error {
	if dst.SetWriteDeadline(until) != nil {
		return ErrUnavailable
	}
	for len(bytes) > 0 {
		if !valid() {
			return ErrUnavailable
		}
		n, err := dst.Write(bytes)
		if n < 0 || n > len(bytes) {
			return ErrUnavailable
		}
		bytes = bytes[n:]
		if err != nil {
			return err
		}
		if n == 0 {
			return io.ErrShortWrite
		}
	}
	return nil
}
func copyStream(dst, src net.Conn, valid func() bool) error {
	buf := make([]byte, BufferBytes)
	for {
		if !valid() || src.SetReadDeadline(time.Now().Add(ReadIdleTimeout)) != nil {
			return ErrUnavailable
		}
		n, err := src.Read(buf)
		if n < 0 || n > len(buf) {
			return ErrUnavailable
		}
		if n > 0 {
			if write(dst, buf[:n], time.Now().Add(WriteTimeout), valid) != nil {
				return ErrUnavailable
			}
		}
		if err != nil {
			return err
		}
		if n == 0 {
			return io.ErrNoProgress
		}
	}
}
