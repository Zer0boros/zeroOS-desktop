package service

import (
	"io"
	"net"
	"regexp"
	"strings"
	"testing"
	"time"

	relay "zeroos.invalid/p3-sidecar"
)

// 69169 B1: the fd-4 drop frame is fixed, allowlisted and carries no peer data.
func TestDropFrameShape(t *testing.T) {
	shape := regexp.MustCompile(`^ZP3DROP1 [a-z]+(-[a-z]+)*\n$`)
	for _, r := range relay.Reasons {
		f := DropFrame(r)
		if !shape.MatchString(f) || len(f) > 40 {
			t.Fatalf("frame %q", f)
		}
	}
	for _, bad := range []relay.Reason{"", "100.64.0.7", "nodekey:" + relay.Reason(strings.Repeat("a", 64)), "tag:zeroos-phone-srvabcdefghijklmnop", "peer-missing\nZP3READY1", "phone.example.invalid"} {
		if DropFrame(bad) != "" {
			t.Fatalf("unlisted %q framed", bad)
		}
	}
}

func TestDropWriterWritesOnlyAllowlistedFrames(t *testing.T) {
	parent, child := net.Pipe()
	defer parent.Close()
	w := newDropWriter(child)
	w.Report("100.64.0.7:41000")
	w.Report(relay.ReasonPeerMissing)
	w.Report(relay.ReasonNotAuthorized)
	want := "ZP3DROP1 peer-missing\nZP3DROP1 not-authorized\n"
	parent.SetReadDeadline(time.Now().Add(2 * time.Second))
	got := make([]byte, len(want))
	if _, err := io.ReadFull(parent, got); err != nil || string(got) != want {
		t.Fatalf("got %q err %v", got, err)
	}
	child.Close()
	w.Close()
}

func TestDropWriterNeverBlocksAndSettles(t *testing.T) {
	parent, child := net.Pipe() // parent never reads
	w := newDropWriter(child)
	begin := time.Now()
	for i := 0; i < 10*DropQueue; i++ {
		w.Report(relay.ReasonTimeout)
	}
	if time.Since(begin) > 100*time.Millisecond || w.lost.Load() == 0 {
		t.Fatal("report blocked or overflow not counted")
	}
	parent.Close()
	child.Close()
	settled := make(chan struct{})
	go func() { w.Close(); close(settled) }()
	select {
	case <-settled:
	case <-time.After(2 * time.Second):
		t.Fatal("writer did not settle")
	}
	w.Report(relay.ReasonTimeout) // after Close: no panic, no write
}
