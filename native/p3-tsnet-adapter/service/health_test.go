package service

import (
	"io"
	"net"
	"regexp"
	"testing"
	"time"

	relay "zeroos.invalid/p3-sidecar"
	adapter "zeroos.invalid/p3-tsnet-adapter"
)

// 69169 B4: the fd-4 health frame is fixed and closed.
func TestHealthFrameShape(t *testing.T) {
	shape := regexp.MustCompile(`^ZP3HEALTH1 control=(ok|unreachable) derp=(ok|degraded|unknown) net=(up|down)\n$`)
	for _, c := range []string{"ok", "unreachable"} {
		for _, d := range []string{"ok", "degraded", "unknown"} {
			for _, n := range []string{"up", "down"} {
				if f := HealthFrame(adapter.Health{Control: c, DERP: d, Net: n}); !shape.MatchString(f) {
					t.Fatalf("frame %q", f)
				}
			}
		}
	}
	for _, bad := range []adapter.Health{{}, {Control: "ok", DERP: "ok", Net: "100.64.0.7"}, {Control: "ok\nZP3READY1", DERP: "ok", Net: "up"}, {Control: "OK", DERP: "ok", Net: "up"}} {
		if HealthFrame(bad) != "" {
			t.Fatalf("framed %+v", bad)
		}
	}
}

// Drops and health share the bounded writer; only the newest pending health is kept.
func TestWriterHealthLatestAndInterleaved(t *testing.T) {
	parent, child := net.Pipe()
	defer parent.Close()
	w := newDropWriter(child)
	w.Health(adapter.Health{Control: "ok", DERP: "ok", Net: "up"})
	want := "ZP3HEALTH1 control=ok derp=ok net=up\n"
	parent.SetReadDeadline(time.Now().Add(2 * time.Second))
	got := make([]byte, len(want))
	if _, err := io.ReadFull(parent, got); err != nil || string(got) != want {
		t.Fatalf("got %q err %v", got, err)
	}
	w.Report(relay.ReasonTimeout)
	want = "ZP3DROP1 timeout\n"
	got = make([]byte, len(want))
	if _, err := io.ReadFull(parent, got); err != nil || string(got) != want {
		t.Fatalf("got %q err %v", got, err)
	}
	w.Health(adapter.Health{Control: "bad"}) // invalid: ignored
	child.Close()
	w.Close()
}

func TestWriterHealthNeverBlocks(t *testing.T) {
	parent, child := net.Pipe() // parent never reads
	w := newDropWriter(child)
	begin := time.Now()
	for i := 0; i < 1000; i++ {
		w.Health(adapter.Health{Control: "ok", DERP: "degraded", Net: "up"})
	}
	if time.Since(begin) > 100*time.Millisecond {
		t.Fatal("health report blocked")
	}
	parent.Close()
	child.Close()
	w.Close()
}
