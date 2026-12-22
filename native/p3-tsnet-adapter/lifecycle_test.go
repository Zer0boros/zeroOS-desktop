package adapter

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"sync"
	"testing"
	"time"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/ipn"
)

type fakeWatch struct {
	updates chan *ipn.Notify
	done    chan struct{}
	once    sync.Once
}

func newWatch() *fakeWatch {
	return &fakeWatch{updates: make(chan *ipn.Notify, 4), done: make(chan struct{})}
}
func (w *fakeWatch) Next() (*ipn.Notify, error) {
	select {
	case n := <-w.updates:
		return n, nil
	case <-w.done:
		return nil, io.EOF
	}
}
func (w *fakeWatch) Close() error { w.once.Do(func() { close(w.done) }); return nil }

type fakeListener struct {
	incoming chan net.Conn
	done     chan struct{}
	once     sync.Once
}

func newListener() *fakeListener {
	return &fakeListener{incoming: make(chan net.Conn, 1), done: make(chan struct{})}
}
func (l *fakeListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.incoming:
		return c, nil
	case <-l.done:
		return nil, net.ErrClosed
	}
}
func (l *fakeListener) Close() error   { l.once.Do(func() { close(l.done) }); return nil }
func (l *fakeListener) Addr() net.Addr { return fakeAddr("synthetic") }

type fakeAddr string

func (a fakeAddr) Network() string { return "synthetic" }
func (a fakeAddr) String() string  { return string(a) }

type fakeRuntime struct {
	mu                                                       sync.Mutex
	calls                                                    []string
	client                                                   Client
	listener                                                 *fakeListener
	startEntered, startRelease, listenEntered, listenRelease chan struct{}
	startErr, closeErr                                       error
	listenErr                                                error
}

func (r *fakeRuntime) record(s string) { r.mu.Lock(); r.calls = append(r.calls, s); r.mu.Unlock() }
func (r *fakeRuntime) has(s string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, v := range r.calls {
		if v == s {
			return true
		}
	}
	return false
}
func (r *fakeRuntime) Start() error {
	r.record("start")
	if r.startEntered != nil {
		close(r.startEntered)
	}
	if r.startRelease != nil {
		<-r.startRelease
	}
	r.record("start-settled")
	return r.startErr
}
func (r *fakeRuntime) LocalClient() (Client, error) { r.record("client"); return r.client, nil }
func (r *fakeRuntime) Listen(network, addr string) (net.Listener, error) {
	r.record("listen:" + network + addr)
	if r.listenEntered != nil {
		close(r.listenEntered)
	}
	if r.listenRelease != nil {
		<-r.listenRelease
	}
	r.record("listen-settled")
	if r.listenErr != nil {
		return nil, r.listenErr
	}
	return r.listener, nil
}
func (r *fakeRuntime) Close() error { r.record("close"); return r.closeErr }
func fakeSetup(t *testing.T) (*Adapter, *fakeRuntime, *fakeWatch) {
	t.Helper()
	w := newWatch()
	r := &fakeRuntime{listener: newListener(), listenEntered: make(chan struct{})}
	// M1: the first watch only reaches Running; the re-opened second watch
	// carries the strict baseline the existing tests feed through w.
	watches := 0
	r.client = &fakeClient{watch: func(_ context.Context, m ipn.NotifyWatchOpt) (Watch, error) {
		if m != WatchMask || m&ipn.NotifyPeerPatches != 0 {
			t.Error("watch mask")
		}
		if watches++; watches == 1 {
			return runningWatch(), nil
		}
		return w, nil
	}, who: func(context.Context, string, string) (*apitype.WhoIsResponse, error) {
		return &apitype.WhoIsResponse{Node: node(2)}, nil
	}}
	a, err := New(selection(), r, func(context.Context, string, string) (net.Conn, error) { return nil, errors.New("no target") })
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if err := a.Stop(ctx); err != nil {
			t.Errorf("cleanup: %v", err)
		}
	})
	return a, r, w
}
func runningWatch() *fakeWatch {
	w := newWatch()
	state := ipn.Running
	w.updates <- &ipn.Notify{State: &state}
	return w
}
func run(a *Adapter, ctx context.Context) <-chan error {
	done := make(chan error, 1)
	go func() { done <- a.Run(ctx) }()
	return done
}
func ended(t *testing.T, ch <-chan error) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(2 * time.Second):
		t.Fatal("run did not settle")
	}
}
func stop(t *testing.T, a *Adapter) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := a.Stop(ctx); err != nil {
		t.Fatal(err)
	}
}
func TestInertAndStopBeforeRun(t *testing.T) {
	a, r, _ := fakeSetup(t)
	if len(r.calls) != 0 {
		t.Fatal("construction started")
	}
	stop(t, a)
	stop(t, a)
	if err := a.Run(context.Background()); err == nil || len(r.calls) != 0 {
		t.Fatal("stopped runtime started")
	}
}
func TestRunValidSnapshotThroughRelay(t *testing.T) {
	a, r, w := fakeSetup(t)
	local, inspect := net.Pipe()
	defer inspect.Close()
	a.dial = func(_ context.Context, network, path string) (net.Conn, error) {
		if network != "unix" || path != selection().UnixPath {
			t.Error("target changed")
		}
		return local, nil
	}
	done := run(a, context.Background())
	w.updates <- baseline()
	wait(t, r.listenEntered)
	phone, server := net.Pipe()
	defer phone.Close()
	r.listener.incoming <- server
	phoneWrite := make(chan error, 1)
	go func() { _, err := phone.Write([]byte("synthetic TLS bytes")); phoneWrite <- err }()
	inspect.SetReadDeadline(time.Now().Add(time.Second))
	prefix := make([]byte, 16)
	if _, err := io.ReadFull(inspect, prefix); err != nil {
		t.Fatal(err)
	}
	rest := make([]byte, int(binary.BigEndian.Uint16(prefix[14:]))+len("synthetic TLS bytes"))
	if _, err := io.ReadFull(inspect, rest); err != nil {
		t.Fatal(err)
	}
	if string(rest[len(rest)-len("synthetic TLS bytes"):]) != "synthetic TLS bytes" {
		t.Fatal("relay did not follow H1")
	}
	if err := <-phoneWrite; err != nil {
		t.Fatal(err)
	}
	stop(t, a)
	ended(t, done)
	if !r.has("close") || a.evidence.Current() {
		t.Fatal("not retired")
	}
}
func TestNoListenerBeforeValidatedBaseline(t *testing.T) {
	a, r, w := fakeSetup(t)
	done := run(a, context.Background())
	n := baseline()
	n.InitialStatus.CurrentTailnet.StableID = "wrong"
	w.updates <- n
	ended(t, done)
	if r.has("listen:tcp:443") {
		t.Fatal("unvalidated listener")
	}
}
func TestStopDuringStartRetainsOwnership(t *testing.T) {
	a, r, _ := fakeSetup(t)
	r.startEntered = make(chan struct{})
	r.startRelease = make(chan struct{})
	done := run(a, context.Background())
	wait(t, r.startEntered)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	if !errors.Is(a.Stop(ctx), context.DeadlineExceeded) {
		t.Fatal("claimed clean")
	}
	if r.has("close") {
		t.Fatal("close raced start")
	}
	close(r.startRelease)
	ended(t, done)
	stop(t, a)
	if !r.has("close") || r.has("client") {
		t.Fatal("startup ownership")
	}
}
func TestStopDuringListenRetainsOwnership(t *testing.T) {
	a, r, w := fakeSetup(t)
	r.listenRelease = make(chan struct{})
	done := run(a, context.Background())
	w.updates <- baseline()
	wait(t, r.listenEntered)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	if !errors.Is(a.Stop(ctx), context.DeadlineExceeded) {
		t.Fatal("claimed clean")
	}
	if r.has("close") {
		t.Fatal("close raced listen")
	}
	close(r.listenRelease)
	ended(t, done)
	stop(t, a)
	if !closed(r.listener.done) {
		t.Fatal("late listener retained")
	}
}
func TestInitialDeadlineAndWatchAcquisition(t *testing.T) {
	for _, acquisition := range []bool{false, true} {
		t.Run(map[bool]string{false: "silent watch", true: "watch acquisition"}[acquisition], func(t *testing.T) {
			a, r, _ := fakeSetup(t)
			deadline := 300 * time.Millisecond
			setDeadline(a, deadline)
			if acquisition {
				r.client = &fakeClient{watch: func(ctx context.Context, _ ipn.NotifyWatchOpt) (Watch, error) { <-ctx.Done(); return nil, ctx.Err() }}
			}
			begin := time.Now()
			done := run(a, context.Background())
			select {
			case <-done:
			case <-time.After(deadline + time.Second):
				t.Fatal("initial timeout")
			}
			elapsed := time.Since(begin)
			if elapsed < deadline || elapsed > deadline+time.Second || r.has("listen:tcp:443") || a.Code() != CodeWaitDeadline {
				t.Fatalf("initial deadline %v", elapsed)
			}
		})
	}
}
func TestWatchLossAndParentCancellation(t *testing.T) {
	for _, parent := range []bool{false, true} {
		t.Run(map[bool]string{false: "watch EOF", true: "parent cancellation"}[parent], func(t *testing.T) {
			a, r, w := fakeSetup(t)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			done := run(a, ctx)
			w.updates <- baseline()
			wait(t, r.listenEntered)
			l := lease(t, a.evidence, "two")
			if parent {
				cancel()
			} else {
				w.Close()
			}
			ended(t, done)
			if l.Current() || !closed(l.Invalidated) || !closed(r.listener.done) || !r.has("close") {
				t.Fatal("loss did not retire")
			}
		})
	}
}
func TestStopCancelsInFlightLookup(t *testing.T) {
	a, r, w := fakeSetup(t)
	entered := make(chan struct{})
	r.client.(*fakeClient).who = func(ctx context.Context, _, _ string) (*apitype.WhoIsResponse, error) {
		close(entered)
		<-ctx.Done()
		return nil, ctx.Err()
	}
	done := run(a, context.Background())
	w.updates <- baseline()
	wait(t, r.listenEntered)
	lookup := make(chan error, 1)
	go func() { _, err := a.evidence.Lookup(context.Background(), "two"); lookup <- err }()
	wait(t, entered)
	stop(t, a)
	ended(t, done)
	if <-lookup == nil {
		t.Fatal("lookup survived")
	}
}
func TestStartErrorSettlesAndRetires(t *testing.T) {
	a, r, _ := fakeSetup(t)
	r.startErr = errors.New("synthetic credential must not escape")
	if err := a.Run(context.Background()); err != ErrUnavailable {
		t.Fatal("unsanitized error")
	}
	if !r.has("close") || r.has("client") {
		t.Fatal("failed startup custody")
	}
}
func TestRuntimeCloseErrorIsNotClean(t *testing.T) {
	w := newWatch()
	r := &fakeRuntime{listener: newListener(), closeErr: errors.New("synthetic secret"), client: &fakeClient{watch: func(context.Context, ipn.NotifyWatchOpt) (Watch, error) { return w, nil }}}
	a, err := New(selection(), r, func(context.Context, string, string) (net.Conn, error) { return nil, ErrUnavailable })
	if err != nil {
		t.Fatal(err)
	}
	w.Close()
	ended(t, run(a, context.Background()))
	if err := a.Stop(context.Background()); err != ErrRetirement {
		t.Fatal("false clean retirement")
	}
}

func TestPreCancelledRunDoesNotStart(t *testing.T) {
	a, r, _ := fakeSetup(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := a.Run(ctx); err != ErrUnavailable {
		t.Fatal("cancelled run result")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.calls) != 0 {
		t.Fatalf("already-cancelled run touched runtime: %v", r.calls)
	}
}

func TestSecondRunCannotDisturbActiveOwner(t *testing.T) {
	a, r, w := fakeSetup(t)
	done := run(a, context.Background())
	w.updates <- baseline()
	wait(t, r.listenEntered)
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	for _, ctx := range []context.Context{context.Background(), cancelled} {
		if err := a.Run(ctx); err != ErrUnavailable {
			t.Fatal("second run accepted")
		}
		if !a.evidence.Current() || r.has("close") {
			t.Fatal("second run cancelled active owner")
		}
	}
	stop(t, a)
	ended(t, done)
	stop(t, a)
	if err := a.Run(context.Background()); err != ErrUnavailable {
		t.Fatal("terminal run revived")
	}
}
