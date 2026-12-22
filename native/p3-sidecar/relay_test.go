package relay

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const service = "srvabcdefghijklmnop"

func peer() Peer {
	return Peer{StableID: "node-fixture", NodeKey: "nodekey:" + strings.Repeat("a", 64), Tags: []string{"tag:zeroos-phone-" + service}, Authorized: true}
}

type address string

func (a address) Network() string { return "fixture" }
func (a address) String() string  { return string(a) }

type named struct {
	net.Conn
	name string
}

func (c named) RemoteAddr() net.Addr { return address(c.name) }

type listener struct {
	queue chan net.Conn
	done  chan struct{}
	once  sync.Once
}

func (l *listener) Accept() (net.Conn, error) {
	select {
	case c := <-l.queue:
		return c, nil
	case <-l.done:
		return nil, net.ErrClosed
	}
}
func (l *listener) Close() error   { l.once.Do(func() { close(l.done) }); return nil }
func (l *listener) Addr() net.Addr { return address("fixture") }

type binding struct {
	valid atomic.Bool
	done  chan struct{}
	once  sync.Once
	p     Peer
}

func newBinding() *binding {
	b := &binding{done: make(chan struct{}), p: peer()}
	b.valid.Store(true)
	return b
}
func (b *binding) revoke() { b.valid.Store(false); b.once.Do(func() { close(b.done) }) }

type evidence struct {
	valid  atomic.Bool
	lost   chan struct{}
	lookup func(context.Context, string) (Lease, error)
}

func (e *evidence) Current() bool                                     { return e.valid.Load() }
func (e *evidence) Lost() <-chan struct{}                             { return e.lost }
func (e *evidence) Lookup(c context.Context, s string) (Lease, error) { return e.lookup(c, s) }
func lease(b *binding) Lease                                          { return Lease{Peer: b.p, Current: b.valid.Load, Invalidated: b.done} }

type rig struct {
	e        *Engine
	l        *listener
	source   *evidence
	b        *binding
	backends chan net.Conn
	runDone  chan struct{}
}

func setup(t *testing.T, modify func(*Config, *rig)) *rig {
	t.Helper()
	r := &rig{l: &listener{queue: make(chan net.Conn, 64), done: make(chan struct{})}, b: newBinding(), backends: make(chan net.Conn, 64), runDone: make(chan struct{})}
	r.source = &evidence{lost: make(chan struct{})}
	r.source.valid.Store(true)
	r.source.lookup = func(context.Context, string) (Lease, error) { return lease(r.b), nil }
	c := Config{ServiceID: service, UnixPath: "/fixture/p3.sock", Listener: r.l, Evidence: r.source, Dial: func(_ context.Context, network, path string) (net.Conn, error) {
		if network != "unix" || path != "/fixture/p3.sock" {
			panic("unexpected destination")
		}
		a, b := net.Pipe()
		r.backends <- b
		return a, nil
	}}
	if modify != nil {
		modify(&c, r)
	}
	var err error
	r.e, err = New(c)
	if err != nil {
		t.Fatal(err)
	}
	go func() { defer close(r.runDone); r.e.Serve(context.Background()) }()
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		if err := r.e.Stop(ctx); err != nil {
			t.Error(err)
		}
		for {
			select {
			case c := <-r.backends:
				c.Close()
			default:
				return
			}
		}
	})
	return r
}
func (r *rig) connect(name string) net.Conn {
	a, b := net.Pipe()
	r.l.queue <- named{Conn: a, name: name}
	return b
}
func backend(t *testing.T, r *rig) net.Conn {
	t.Helper()
	select {
	case b := <-r.backends:
		return b
	case <-time.After(2 * time.Second):
		t.Fatal("no backend")
		return nil
	}
}
func frame(t *testing.T, c net.Conn) []byte {
	t.Helper()
	c.SetReadDeadline(time.Now().Add(2 * time.Second))
	h := make([]byte, 16)
	if _, e := io.ReadFull(c, h); e != nil {
		t.Fatal(e)
	}
	body := make([]byte, int(binary.BigEndian.Uint16(h[14:])))
	if _, e := io.ReadFull(c, body); e != nil {
		t.Fatal(e)
	}
	c.SetReadDeadline(time.Time{})
	return append(h, body...)
}
func refused(t *testing.T, c net.Conn) {
	t.Helper()
	c.SetReadDeadline(time.Now().Add(2 * time.Second))
	b := make([]byte, 1)
	_, e := c.Read(b)
	if e == nil {
		t.Fatal("unexpected data")
	}
	if n, ok := e.(net.Error); ok && n.Timeout() {
		t.Fatal("not closed")
	}
}
func await(t *testing.T, f func() bool) {
	t.Helper()
	end := time.Now().Add(2 * time.Second)
	for time.Now().Before(end) {
		if f() {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("condition timeout")
}

func TestGoldenHeader(t *testing.T) {
	data, e := os.ReadFile("../../shared/contracts/p3Codec.vectors.json")
	if e != nil {
		t.Fatal(e)
	}
	var v struct {
		Sidecar struct {
			ConnectionIDHex string
			StableNodeID    string
			NodeKey         string
			Tags            []string
			HeaderHex       string
		}
	}
	if e = json.Unmarshal(data, &v); e != nil {
		t.Fatal(e)
	}
	raw, _ := hex.DecodeString(v.Sidecar.ConnectionIDHex)
	var id [16]byte
	copy(id[:], raw)
	h, e := EncodeHeader(id, Peer{StableID: v.Sidecar.StableNodeID, NodeKey: v.Sidecar.NodeKey, Tags: v.Sidecar.Tags})
	if e != nil {
		t.Fatal(e)
	}
	if hex.EncodeToString(h) != v.Sidecar.HeaderHex {
		t.Fatal("cross-language bytes differ")
	}
}
func TestHeaderRejectsInvalidFields(t *testing.T) {
	cases := []Peer{}
	for _, id := range []string{"", strings.Repeat("n", 65), "bad\nid", "bad\u0085id", string([]byte{255})} {
		p := peer()
		p.StableID = id
		cases = append(cases, p)
	}
	for _, key := range []string{"nodekey:" + strings.Repeat("A", 64), "nodekey:" + strings.Repeat("a", 63)} {
		p := peer()
		p.NodeKey = key
		cases = append(cases, p)
	}
	for _, tags := range [][]string{nil, {"tag:a", "tag:a"}, {"tag:UPPER"}, {"tag:a,"}, {"tag:" + strings.Repeat("a", 65)}} {
		p := peer()
		p.Tags = tags
		cases = append(cases, p)
	}
	for i, p := range cases {
		if _, e := EncodeHeader([16]byte{}, p); e == nil {
			t.Fatalf("case%d admitted", i)
		}
	}
}
func TestRoundTripFreshFramesAndEOF(t *testing.T) {
	r := setup(t, nil)
	a := r.connect("a")
	b := backend(t, r)
	first := frame(t, b)
	x := bytes.Repeat([]byte{0, 1, 2, 255}, BufferBytes)
	writeDone := make(chan error, 1)
	go func() { _, e := a.Write(x); writeDone <- e }()
	got := make([]byte, len(x))
	if _, e := io.ReadFull(b, got); e != nil {
		t.Fatal(e)
	}
	if !bytes.Equal(x, got) {
		t.Fatal("corrupt forward")
	}
	if e := <-writeDone; e != nil {
		t.Fatal(e)
	}
	go func() { _, e := b.Write([]byte("reply")); writeDone <- e }()
	reply := make([]byte, 5)
	io.ReadFull(a, reply)
	if string(reply) != "reply" {
		t.Fatal("reverse")
	}
	<-writeDone
	c := r.connect("b")
	d := backend(t, r)
	second := frame(t, d)
	if bytes.Equal(first[19:35], second[19:35]) {
		t.Fatal("reused connection ID")
	}
	a.Close()
	refused(t, b)
	d.Close()
	refused(t, c)
	await(t, func() bool { n, _ := r.e.Counts(); return n == 0 })
}
func TestWrongEvidenceAndRandomRefuseLocally(t *testing.T) {
	for _, mode := range []string{"missing", "wrong-tag", "unauthorized", "expired", "invalid-lease", "random"} {
		t.Run(mode, func(t *testing.T) {
			r := setup(t, func(c *Config, r *rig) {
				if mode == "random" {
					c.Random = errorReader{}
					return
				}
				r.source.lookup = func(_ context.Context, name string) (Lease, error) {
					if name == "good" {
						return lease(r.b), nil
					}
					p := newBinding()
					switch mode {
					case "missing":
						return Lease{}, ErrUnavailable
					case "wrong-tag":
						p.p.Tags = []string{"tag:foreign"}
					case "unauthorized":
						p.p.Authorized = false
					case "expired":
						p.p.ExpiresAt = time.Now().Add(-time.Second)
					case "invalid-lease":
						p.revoke()
					}
					return lease(p), nil
				}
			})
			a := r.connect("bad")
			refused(t, a)
			await(t, func() bool { n, _ := r.e.Counts(); return n == 0 })
			if mode != "random" {
				good := r.connect("good")
				b := backend(t, r)
				frame(t, b)
				good.Close()
				b.Close()
			}
		})
	}
}

type errorReader struct{}

func (errorReader) Read([]byte) (int, error) { return 0, io.ErrUnexpectedEOF }
func TestLookupChangedGenerationAndDeadline(t *testing.T) {
	for _, mode := range []string{"changed", "timeout"} {
		t.Run(mode, func(t *testing.T) {
			entered, release := make(chan struct{}), make(chan struct{})
			r := setup(t, func(_ *Config, r *rig) {
				r.source.lookup = func(ctx context.Context, _ string) (Lease, error) {
					close(entered)
					if mode == "timeout" {
						<-ctx.Done()
						return Lease{}, ctx.Err()
					}
					<-release
					return lease(r.b), nil
				}
			})
			a := r.connect("a")
			<-entered
			if mode == "changed" {
				r.b.revoke()
				close(release)
			}
			refused(t, a)
			await(t, func() bool { n, l := r.e.Counts(); return n == 0 && l == 0 })
			select {
			case <-r.backends:
				t.Fatal("dial after refused lookup")
			default:
			}
		})
	}
}
func TestRemovalDuringDialClosesReturnedStream(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	var other net.Conn
	r := setup(t, func(c *Config, r *rig) {
		c.Dial = func(ctx context.Context, _, _ string) (net.Conn, error) {
			close(entered)
			<-release
			a, b := net.Pipe()
			other = b
			return a, nil
		}
	})
	a := r.connect("a")
	<-entered
	r.b.revoke()
	close(release)
	refused(t, a)
	await(t, func() bool { n, _ := r.e.Counts(); return n == 0 })
	refused(t, other)
	other.Close()
}
func TestWriteDeadlineAndRevocationDuringHeader(t *testing.T) {
	for _, mode := range []string{"deadline", "revoked"} {
		t.Run(mode, func(t *testing.T) {
			r := setup(t, nil)
			a := r.connect("a")
			b := backend(t, r) // deliberately do not consume H1
			if mode == "revoked" {
				r.b.revoke()
			}
			refused(t, a)
			refused(t, b)
			await(t, func() bool { n, _ := r.e.Counts(); return n == 0 })
		})
	}
}
func TestSpecificRevocationPreservesOtherPeer(t *testing.T) {
	bad := newBinding()
	r := setup(t, func(_ *Config, r *rig) {
		r.source.lookup = func(_ context.Context, name string) (Lease, error) {
			if name == "bad" {
				return lease(bad), nil
			}
			return lease(r.b), nil
		}
	})
	a := r.connect("bad")
	b := backend(t, r)
	frame(t, b)
	good := r.connect("good")
	d := backend(t, r)
	frame(t, d)
	bad.revoke()
	refused(t, a)
	refused(t, b)
	done := make(chan error, 1)
	go func() { _, e := good.Write([]byte("ok")); done <- e }()
	x := make([]byte, 2)
	io.ReadFull(d, x)
	if string(x) != "ok" {
		t.Fatal("other peer lost")
	}
	if e := <-done; e != nil {
		t.Fatal(e)
	}
	good.Close()
	d.Close()
}
func TestGlobalWatchLossAndStopAreTerminal(t *testing.T) {
	r := setup(t, nil)
	a := r.connect("a")
	b := backend(t, r)
	frame(t, b)
	r.source.valid.Store(false)
	close(r.source.lost)
	refused(t, a)
	refused(t, b)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if e := r.e.Stop(ctx); e != nil {
		t.Fatal(e)
	}
	if e := r.e.Stop(ctx); e != nil {
		t.Fatal(e)
	}
	if e := r.e.Serve(ctx); e == nil {
		t.Fatal("restarted")
	}
}
func TestLookupBudgetNoQueueAndCancellationSettlement(t *testing.T) {
	entered := make(chan struct{}, 8)
	release := make(chan struct{})
	r := setup(t, func(_ *Config, r *rig) {
		r.source.lookup = func(context.Context, string) (Lease, error) { entered <- struct{}{}; <-release; return lease(r.b), nil }
	})
	clients := make([]net.Conn, 8)
	for i := range clients {
		clients[i] = r.connect("a")
		<-entered
	}
	ninth := r.connect("ninth")
	refused(t, ninth)
	n, l := r.e.Counts()
	if n != 8 || l != 8 {
		t.Fatalf("counts%d/%d", n, l)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if e := r.e.Stop(ctx); !errors.Is(e, context.DeadlineExceeded) {
		t.Fatal("false clean stop", e)
	}
	n, l = r.e.Counts()
	if n != 8 || l != 8 {
		t.Fatal("released unretired work")
	}
	close(release)
	ctx2, cancel2 := context.WithTimeout(context.Background(), time.Second)
	defer cancel2()
	if e := r.e.Stop(ctx2); e != nil {
		t.Fatal(e)
	}
	for _, c := range clients {
		refused(t, c)
	}
}
func TestThirtyTwoSlotsIncludeActiveRelays(t *testing.T) {
	r := setup(t, nil)
	clients := []net.Conn{}
	servers := []net.Conn{}
	for i := 0; i < MaxRelays; i++ {
		clients = append(clients, r.connect("peer"))
		b := backend(t, r)
		frame(t, b)
		servers = append(servers, b)
	}
	excess := r.connect("excess")
	refused(t, excess)
	n, _ := r.e.Counts()
	if n != MaxRelays {
		t.Fatal(n)
	}
	for _, c := range clients {
		c.Close()
	}
	for _, c := range servers {
		c.Close()
	}
}

type shortConn struct {
	net.Conn
	zero bool
}

func (c shortConn) Write(p []byte) (int, error) {
	if c.zero {
		return 0, nil
	}
	if len(p) > 3 {
		p = p[:3]
	}
	return c.Conn.Write(p)
}
func TestHeaderShortWritesAndZeroWrite(t *testing.T) {
	for _, zero := range []bool{false, true} {
		t.Run(map[bool]string{false: "short", true: "zero"}[zero], func(t *testing.T) {
			r := setup(t, func(c *Config, r *rig) {
				c.Dial = func(context.Context, string, string) (net.Conn, error) {
					a, b := net.Pipe()
					r.backends <- b
					return shortConn{Conn: a, zero: zero}, nil
				}
			})
			a := r.connect("a")
			b := backend(t, r)
			if zero {
				refused(t, a)
				refused(t, b)
			} else {
				frame(t, b)
				a.Close()
				b.Close()
			}
		})
	}
}
func TestBackpressureBoundedAndStopUnblocks(t *testing.T) {
	r := setup(t, nil)
	a := r.connect("a")
	b := backend(t, r)
	frame(t, b)
	done := make(chan error, 1)
	go func() { _, e := a.Write(make([]byte, BufferBytes*4)); done <- e }()
	select {
	case <-done:
		t.Fatal("unbounded read ahead")
	case <-time.After(30 * time.Millisecond):
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if e := r.e.Stop(ctx); e != nil {
		t.Fatal(e)
	}
	select {
	case e := <-done:
		if e == nil {
			t.Fatal("write survived stop")
		}
	case <-time.After(time.Second):
		t.Fatal("write blocked after stop")
	}
	b.Close()
}

type partialErrorConn struct{ net.Conn }

func (c partialErrorConn) Write(p []byte) (int, error) {
	if len(p) > 3 {
		p = p[:3]
	}
	n, _ := c.Conn.Write(p)
	return n, io.ErrUnexpectedEOF
}
func TestPartialHeaderErrorNeverRetriesFrame(t *testing.T) {
	r := setup(t, func(c *Config, r *rig) {
		c.Dial = func(context.Context, string, string) (net.Conn, error) {
			a, b := net.Pipe()
			r.backends <- b
			return partialErrorConn{a}, nil
		}
	})
	a := r.connect("a")
	b := backend(t, r)
	b.SetReadDeadline(time.Now().Add(time.Second))
	got, e := io.ReadAll(b)
	if e != nil {
		t.Fatal(e)
	}
	if !bytes.Equal(got, []byte{13, 10, 13}) {
		t.Fatalf("unexpected partial frame %x", got)
	}
	refused(t, a)
}
func TestDialDeadlineAndFutureExpiry(t *testing.T) {
	t.Run("dial", func(t *testing.T) {
		r := setup(t, func(c *Config, _ *rig) {
			c.Dial = func(ctx context.Context, _, _ string) (net.Conn, error) { <-ctx.Done(); return nil, ctx.Err() }
		})
		a := r.connect("a")
		refused(t, a)
	})
	t.Run("expiry", func(t *testing.T) {
		r := setup(t, func(_ *Config, r *rig) { r.b.p.ExpiresAt = time.Now().Add(200 * time.Millisecond) })
		a := r.connect("a")
		b := backend(t, r)
		frame(t, b)
		refused(t, a)
		refused(t, b)
	})
}
func TestBlockedTransferWriteExpires(t *testing.T) {
	r := setup(t, nil)
	a := r.connect("a")
	b := backend(t, r)
	frame(t, b)
	done := make(chan error, 1)
	started := time.Now()
	go func() { _, e := a.Write(make([]byte, BufferBytes*4)); done <- e }()
	select {
	case e := <-done:
		if e == nil {
			t.Fatal("blocked write succeeded")
		}
	case <-time.After(7 * time.Second):
		t.Fatal("write deadline failed")
	}
	elapsed := time.Since(started)
	if elapsed < 4500*time.Millisecond || elapsed > 6500*time.Millisecond {
		t.Fatal(elapsed)
	}
	refused(t, b)
}
func TestParentCancellationAndStopBeforeServe(t *testing.T) {
	for _, before := range []bool{false, true} {
		l := &listener{queue: make(chan net.Conn), done: make(chan struct{})}
		s := &evidence{lost: make(chan struct{})}
		s.valid.Store(true)
		e, err := New(Config{ServiceID: service, UnixPath: "/fixture/p3.sock", Listener: l, Evidence: s, Dial: func(context.Context, string, string) (net.Conn, error) { return nil, ErrUnavailable }})
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan struct{})
		if before {
			if err = e.Stop(context.Background()); err != nil {
				t.Fatal(err)
			}
			if e.Serve(ctx) == nil {
				t.Fatal("resurrected")
			}
			close(done)
		} else {
			go func() { e.Serve(ctx); close(done) }()
			cancel()
		}
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Fatal("parent stop did not settle")
		}
		cancel()
	}
}
