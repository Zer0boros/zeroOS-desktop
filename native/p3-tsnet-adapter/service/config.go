// Package service is the inactive, one-shot normal-service starter. It never
// enrolls or selects an identity; trusted composition must supply that choice.
package service

import (
	"bytes"
	"encoding/binary"
	"io"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"

	"tailscale.com/types/key"
	adapter "zeroos.invalid/p3-tsnet-adapter"
)

const HostedControlURL = "https://controlplane.tailscale.com"
const MaxFrame = 8192

var hostname = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)

type Config struct {
	Selection                       adapter.Selection
	Directory, Hostname, ControlURL string
}

func plain(s string, max int) bool {
	return len(s) > 0 && len(s) <= max && utf8.ValidString(s) && strings.IndexFunc(s, func(r rune) bool { return r < 32 || r >= 127 && r <= 159 }) < 0
}

// DecodeConfig consumes one packet only. Run monitors all following bytes/EOF.
func DecodeConfig(r io.Reader, target string) (Config, error) {
	var empty Config
	var header [12]byte
	if _, err := io.ReadFull(r, header[:]); err != nil || string(header[:8]) != "ZP3CFG1\n" {
		return empty, adapter.ErrUnavailable
	}
	size := binary.BigEndian.Uint32(header[8:])
	if size == 0 || size > MaxFrame {
		return empty, adapter.ErrUnavailable
	}
	payload := make([]byte, int(size))
	if _, err := io.ReadFull(r, payload); err != nil {
		return empty, adapter.ErrUnavailable
	}
	body := bytes.NewReader(payload)
	var values [7]string
	for i := range values {
		var n uint16
		if binary.Read(body, binary.BigEndian, &n) != nil || int(n) > body.Len() {
			return empty, adapter.ErrUnavailable
		}
		b := make([]byte, int(n))
		if _, err := io.ReadFull(body, b); err != nil {
			return empty, adapter.ErrUnavailable
		}
		values[i] = string(b)
		if !plain(values[i], 4096) {
			return empty, adapter.ErrUnavailable
		}
	}
	if body.Len() != 0 {
		return empty, adapter.ErrUnavailable
	}
	var node key.NodePublic
	if node.UnmarshalText([]byte(values[3])) != nil || node.IsZero() {
		return empty, adapter.ErrUnavailable
	}
	encoded, _ := node.MarshalText()
	if string(encoded) != values[3] {
		return empty, adapter.ErrUnavailable
	}
	c := Config{Selection: adapter.Selection{ServiceID: values[0], TailnetID: values[1], SelfStableID: values[2], SelfKey: node, UnixPath: target}, Directory: values[4], Hostname: values[5], ControlURL: values[6]}
	if !c.Selection.Valid() || !filepath.IsAbs(c.Directory) || filepath.Clean(c.Directory) != c.Directory || !hostname.MatchString(c.Hostname) || c.ControlURL != HostedControlURL {
		return empty, adapter.ErrUnavailable
	}
	return c, nil
}
