package service

import (
	"io"
	"net"
	"time"
)

// ReadyFrame is the M5 readiness frame: exactly these 10 bytes, no payload,
// written once on the existing fd-4 parent channel after ZP3BOOT1\n and the
// config frame, and only after the strict baseline AND :443 Listen succeeded.
// After it, only fixed drop frames (drops.go, 69169 B1) are written on fd 4.
// The child never closes fd 4 to signal anything; readiness ends at child exit
// or fd-4 close.
const ReadyFrame = "ZP3READY1\n"

// ReadyWriteTimeout bounds the single frame write (same 5 s as the BOOT step).
const ReadyWriteTimeout = 5 * time.Second

// writeReady writes the frame with a bounded write deadline and reports
// whether all 10 bytes were written. The adapter calls it at most once.
func writeReady(parent net.Conn) bool {
	if parent == nil || parent.SetWriteDeadline(time.Now().Add(ReadyWriteTimeout)) != nil {
		return false
	}
	n, err := io.WriteString(parent, ReadyFrame)
	if parent.SetWriteDeadline(time.Time{}) != nil {
		return false
	}
	return err == nil && n == len(ReadyFrame)
}
