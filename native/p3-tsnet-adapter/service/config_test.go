package service

import (
	"bytes"
	"encoding/binary"
	"strings"
	"testing"
)

func packet(fields []string) []byte {
	var b bytes.Buffer
	for _, s := range fields {
		binary.Write(&b, binary.BigEndian, uint16(len(s)))
		b.WriteString(s)
	}
	out := []byte("ZP3CFG1\n")
	out = binary.BigEndian.AppendUint32(out, uint32(b.Len()))
	return append(out, b.Bytes()...)
}
func fields() []string {
	return []string{"srvabcdefghijklmnop", "tailnet-fixture", "server-fixture", "nodekey:" + strings.Repeat("a", 64), "/private/tmp/p3-fixture-state", "p3-fixture", "https://controlplane.tailscale.com"}
}
func TestConfig(t *testing.T) {
	p := packet(fields())
	c, err := DecodeConfig(bytes.NewReader(p), "/private/tmp/control.sock")
	if err != nil || c.Selection.ServiceID != fields()[0] || c.Directory != fields()[4] {
		t.Fatal("valid frame refused", err)
	}
	cases := [][]byte{nil, p[:7], p[:len(p)-1]}
	bad := append([]byte{}, p...)
	bad[0] = 'X'
	cases = append(cases, bad)
	bad = append([]byte{}, p...)
	binary.BigEndian.PutUint32(bad[8:], 8193)
	cases = append(cases, bad)
	for i, b := range cases {
		if _, err := DecodeConfig(bytes.NewReader(b), "/private/tmp/control.sock"); err == nil {
			t.Fatalf("invalid frame %d accepted", i)
		}
	}
	for i, s := range []string{"srvwrong", "", "bad\nidentity", "nodekey:" + strings.Repeat("0", 64), "relative", "UPPER", "https://foreign.invalid"} {
		f := fields()
		f[i] = s
		if _, err := DecodeConfig(bytes.NewReader(packet(f)), "/private/tmp/control.sock"); err == nil {
			t.Fatalf("invalid field %d accepted", i)
		}
	}
	bad = append([]byte{}, p...)
	binary.BigEndian.PutUint32(bad[8:], uint32(len(p)-11))
	bad = append(bad, 0)
	if _, err := DecodeConfig(bytes.NewReader(bad), "/private/tmp/control.sock"); err == nil {
		t.Fatal("trailing payload accepted")
	}
	if _, err := DecodeConfig(bytes.NewReader(p), "relative"); err == nil {
		t.Fatal("bad target accepted")
	}
}
