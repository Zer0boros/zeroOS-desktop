package service

import (
	"io"
	"net"
	"testing"
	"time"
)

// M5: the frame is exactly the 10 bytes ZP3READY1\n and a broken channel fails.
func TestM5ReadyFrameBytes(t *testing.T) {
	if ReadyFrame != "ZP3READY1\n" || len(ReadyFrame) != 10 {
		t.Fatal("frame changed")
	}
	parent, child := net.Pipe()
	defer parent.Close()
	got := make(chan []byte, 1)
	go func() {
		parent.SetReadDeadline(time.Now().Add(time.Second))
		b := make([]byte, 10)
		_, err := io.ReadFull(parent, b)
		if err != nil {
			b = nil
		}
		got <- b
	}()
	if !writeReady(child) {
		t.Fatal("write")
	}
	if string(<-got) != "ZP3READY1\n" {
		t.Fatal("bytes")
	}
	child.Close()
	if writeReady(child) || writeReady(nil) {
		t.Fatal("closed channel reported ready")
	}
}
