package service

import (
	"net"
	"sync"
	"sync/atomic"
	"time"

	relay "zeroos.invalid/p3-sidecar"
	adapter "zeroos.invalid/p3-tsnet-adapter"
)

// DropFramePrefix starts one of the two fd-4 frames allowed after ZP3READY1\n (69169
// B1): "ZP3DROP1 <reason>\n", where reason is one relay.Reasons entry. No peer
// key, node name, address, tag value or SDK text is ever written.
const DropFramePrefix = "ZP3DROP1 "

// HealthFramePrefix starts the 69169 B4 health frame, also only after READY:
// "ZP3HEALTH1 control=<ok|unreachable> derp=<ok|degraded|unknown> net=<up|down>\n".
// Closed tokens only (adapter.ValidHealth); no SDK text.
const HealthFramePrefix = "ZP3HEALTH1 "

// HealthFrame returns the exact frame for a valid report, else "".
func HealthFrame(h adapter.Health) string {
	if !adapter.ValidHealth(h) {
		return ""
	}
	return HealthFramePrefix + "control=" + h.Control + " derp=" + h.DERP + " net=" + h.Net + "\n"
}

// DropQueue bounds pending frames. Report never blocks admission; overflow is
// counted and discarded (the parent rate-limits what it logs anyway).
const DropQueue = 32

type dropWriter struct {
	conn     net.Conn
	queue    chan relay.Reason
	done     chan struct{}
	finished chan struct{}
	once     sync.Once
	lost     atomic.Uint64
	health   atomic.Pointer[string] // latest pending health frame; a newer one replaces it
	kick     chan struct{}
}

func newDropWriter(conn net.Conn) *dropWriter {
	w := &dropWriter{conn: conn, queue: make(chan relay.Reason, DropQueue), done: make(chan struct{}), finished: make(chan struct{}), kick: make(chan struct{}, 1)}
	go w.run()
	return w
}

// DropFrame returns the exact frame for an allowlisted reason, else "".
func DropFrame(r relay.Reason) string {
	if !relay.ValidReason(r) {
		return ""
	}
	return DropFramePrefix + string(r) + "\n"
}

// Report queues one reason without blocking.
func (w *dropWriter) Report(r relay.Reason) {
	if !relay.ValidReason(r) {
		return
	}
	select {
	case <-w.done:
	case w.queue <- r:
	default:
		w.lost.Add(1)
	}
}

// Health queues the latest health report without blocking (69169 B4). Only
// the newest pending report is kept: health is state, not an event stream.
func (w *dropWriter) Health(h adapter.Health) {
	frame := HealthFrame(h)
	if frame == "" {
		return
	}
	w.health.Store(&frame)
	select {
	case w.kick <- struct{}{}:
	default:
	}
}

func (w *dropWriter) write(frame string) bool {
	if w.conn.SetWriteDeadline(time.Now().Add(ReadyWriteTimeout)) != nil {
		return false
	}
	n, err := w.conn.Write([]byte(frame))
	return err == nil && n == len(frame) // false: parent channel broken; its monitor ends the run
}

func (w *dropWriter) run() {
	defer close(w.finished)
	for {
		select {
		case <-w.done:
			return
		case r := <-w.queue:
			if !w.write(DropFrame(r)) {
				return
			}
		case <-w.kick:
			if f := w.health.Swap(nil); f != nil && !w.write(*f) {
				return
			}
		}
	}
}

// Close stops the writer and waits for it. Call after the parent is closed (or
// with no write in flight) so a blocked write cannot delay it past its deadline.
func (w *dropWriter) Close() {
	w.once.Do(func() { close(w.done) })
	<-w.finished
}
