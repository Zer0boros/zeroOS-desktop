package relay

import (
	"context"
	"errors"
	"net"
	"regexp"
	"testing"
	"time"
)

// 69169 B1: every refusal before hand-off reports exactly one fixed reason.
func TestDropReasonAllowlist(t *testing.T) {
	shape := regexp.MustCompile(`^[a-z]+(-[a-z]+)*$`)
	seen := map[Reason]bool{}
	for _, r := range Reasons {
		if !ValidReason(r) || !shape.MatchString(string(r)) || len(r) > 24 || seen[r] {
			t.Fatalf("bad reason %q", r)
		}
		seen[r] = true
	}
	if len(Reasons) != 15 || ValidReason("100.64.0.1") || ValidReason("") || ValidReason("nodekey:ab") {
		t.Fatal("allowlist not closed")
	}
	err := Refuse(ReasonPeerMissing)
	if !errors.Is(err, ErrUnavailable) || ReasonOf(err) != ReasonPeerMissing || ReasonOf(errors.New("secret text")) != ReasonUnavailable {
		t.Fatal("refusal mapping")
	}
	if ReasonOf(Refuse("tag:zeroos-phone-x")) != ReasonInternal || err.Error() != "P3 relay refused" {
		t.Fatal("unlisted reason or error text escaped")
	}
}

func dropRig(t *testing.T, mode string) (*rig, chan Reason) {
	drops := make(chan Reason, 16)
	r := setup(t, func(c *Config, r *rig) {
		c.Drop = func(x Reason) { drops <- x }
		switch mode {
		case "random":
			c.Random = errorReader{}
		case "dial":
			c.Dial = func(context.Context, string, string) (net.Conn, error) { return nil, ErrUnavailable }
		}
		r.source.lookup = func(ctx context.Context, name string) (Lease, error) {
			if name == "good" {
				return lease(r.b), nil
			}
			p := newBinding()
			switch mode {
			case "peer-missing":
				return Lease{}, Refuse(ReasonPeerMissing)
			case "unavailable":
				return Lease{}, ErrUnavailable
			case "timeout":
				<-ctx.Done()
				return Lease{}, ctx.Err()
			case "wrong-tag":
				p.p.Tags = []string{"tag:foreign"}
			case "unauthorized":
				p.p.Authorized = false
			case "revoked":
				p.revoke()
			case "bad-lease":
				return Lease{Peer: p.p}, nil
			}
			return lease(p), nil
		}
	})
	return r, drops
}
func TestEveryRefusalReportsOneReason(t *testing.T) {
	for mode, want := range map[string]Reason{"peer-missing": ReasonPeerMissing, "unavailable": ReasonUnavailable, "timeout": ReasonTimeout,
		"wrong-tag": ReasonTagMismatch, "unauthorized": ReasonNotAuthorized, "revoked": ReasonLease, "bad-lease": ReasonLease,
		"random": ReasonInternal, "dial": ReasonDial} {
		t.Run(mode, func(t *testing.T) {
			r, drops := dropRig(t, mode)
			refused(t, r.connect("bad"))
			select {
			case got := <-drops:
				if got != want {
					t.Fatalf("reason %q want %q", got, want)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("no reason")
			}
			await(t, func() bool { n, _ := r.e.Counts(); return n == 0 })
			select {
			case extra := <-drops:
				t.Fatalf("second reason %q", extra)
			default:
			}
		})
	}
}
func TestAdmittedConnectionReportsNothing(t *testing.T) {
	r, drops := dropRig(t, "")
	good := r.connect("good")
	b := backend(t, r)
	frame(t, b)
	good.Close()
	b.Close()
	await(t, func() bool { n, _ := r.e.Counts(); return n == 0 })
	select {
	case x := <-drops:
		t.Fatalf("admitted connection reported %q", x)
	default:
	}
}
func TestLookupBudgetFitsAdmission(t *testing.T) {
	if PeerWait != 750*time.Millisecond || LookupTimeout != OperationTimeout+PeerWait || LookupTimeout+OperationTimeout/2 > AdmissionTimeout {
		t.Fatal("lookup budget leaves no room for dial and header inside admission")
	}
}
func TestLookupCapacityReportsCapacity(t *testing.T) {
	release := make(chan struct{})
	entered := make(chan struct{}, MaxLookups)
	drops := make(chan Reason, 4)
	r := setup(t, func(c *Config, r *rig) {
		c.Drop = func(x Reason) { drops <- x }
		r.source.lookup = func(context.Context, string) (Lease, error) {
			entered <- struct{}{}
			<-release
			return Lease{}, ErrUnavailable
		}
	})
	for i := 0; i < MaxLookups; i++ {
		r.connect("a")
		<-entered
	}
	refused(t, r.connect("ninth"))
	if got := <-drops; got != ReasonCapacity {
		t.Fatalf("reason %q", got)
	}
	close(release)
}
