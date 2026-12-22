package relay

import (
	"context"
	"io"
	"net"
	"sync"
	"testing"
	"time"
)

// Only read time is virtual: production Engine/copyStream and net.Pipe byte
// forwarding, write deadlines, closure and lease checks all remain real.
// Each observed production deadline is converted to its duration at the current
// virtual instant. No production timing knobs or network listeners are added.
type idleClockConn struct {
	net.Conn
	mu                sync.Mutex
	elapsed, deadline time.Duration
	armed             chan struct{}
}

func newIdleClockConn(c net.Conn) *idleClockConn {
	return &idleClockConn{Conn: c, armed: make(chan struct{}, 16)}
}
func (c *idleClockConn) SetReadDeadline(until time.Time) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if until.IsZero() {
		c.deadline = 0
	} else {
		c.deadline = c.elapsed + time.Until(until).Round(time.Second)
	}
	err := c.Conn.SetReadDeadline(time.Time{})
	c.armed <- struct{}{}
	return err
}
func (c *idleClockConn) advance(by time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.elapsed += by
	if c.deadline > 0 && c.elapsed >= c.deadline {
		c.Conn.SetReadDeadline(time.Now().Add(-time.Second))
	}
}
func (c *idleClockConn) wait(t *testing.T) {
	t.Helper()
	select {
	case <-c.armed:
	case <-time.After(2 * time.Second):
		t.Fatal("relay did not arm read deadline")
	}
}
func quietRelay(t *testing.T) (*rig, net.Conn, net.Conn, *idleClockConn, *idleClockConn) {
	t.Helper()
	localReady := make(chan *idleClockConn, 1)
	r := setup(t, func(c *Config, r *rig) {
		c.Dial = func(context.Context, string, string) (net.Conn, error) {
			a, b := net.Pipe()
			local := newIdleClockConn(a)
			localReady <- local
			r.backends <- b
			return local, nil
		}
	})
	a, phone := net.Pipe()
	remote := newIdleClockConn(a)
	r.l.queue <- named{Conn: remote, name: "quiet-phone"}
	b := backend(t, r)
	frame(t, b)
	local := <-localReady
	remote.wait(t)
	local.wait(t)
	return r, phone, b, remote, local
}
func relayBytes(t *testing.T, from, to net.Conn, text string) {
	t.Helper()
	done := make(chan error, 1)
	go func() { _, err := io.WriteString(from, text); done <- err }()
	to.SetReadDeadline(time.Now().Add(2 * time.Second))
	got := make([]byte, len(text))
	if _, err := io.ReadFull(to, got); err != nil {
		t.Fatal(err)
	}
	to.SetReadDeadline(time.Time{})
	if string(got) != text {
		t.Fatalf("forwarded %q, want %q", got, text)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}
func TestQuietPersonalReplyAndSameStreamReuse(t *testing.T) {
	_, phone, backend, remote, local := quietRelay(t)
	relayBytes(t, phone, backend, "request-one")
	remote.wait(t)
	// No bytes in either direction for 140 seconds: longer than the former45s
	// deadline and inside the Personal handler's145s ceiling.
	remote.advance(140 * time.Second)
	local.advance(140 * time.Second)
	relayBytes(t, backend, phone, "reply-one")
	local.wait(t)
	relayBytes(t, phone, backend, "request-two")
	remote.wait(t)
	remote.advance(140 * time.Second)
	local.advance(140 * time.Second)
	relayBytes(t, backend, phone, "reply-two")
	local.wait(t)
}
func TestQuietPersonalRelayStillExpiresAndReleasesSlot(t *testing.T) {
	if ReadIdleTimeout <= 155*time.Second || ReadIdleTimeout > 160*time.Second {
		t.Fatalf("relay idle must be outside155s proxy and bounded at160s, got %s", ReadIdleTimeout)
	}
	r, phone, backend, remote, local := quietRelay(t)
	remote.advance(161 * time.Second)
	local.advance(161 * time.Second)
	refused(t, phone)
	refused(t, backend)
	await(t, func() bool { n, l := r.e.Counts(); return n == 0 && l == 0 })
}
func TestQuietPersonalRelayRevocationAndStop(t *testing.T) {
	for _, stop := range []bool{false, true} {
		t.Run(map[bool]string{false: "revoke", true: "stop"}[stop], func(t *testing.T) {
			r, phone, backend, remote, local := quietRelay(t)
			remote.advance(60 * time.Second)
			local.advance(60 * time.Second)
			if stop {
				ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
				defer cancel()
				if err := r.e.Stop(ctx); err != nil {
					t.Fatal(err)
				}
			} else {
				r.b.revoke()
			}
			refused(t, phone)
			refused(t, backend)
			await(t, func() bool { n, l := r.e.Counts(); return n == 0 && l == 0 })
		})
	}
}
