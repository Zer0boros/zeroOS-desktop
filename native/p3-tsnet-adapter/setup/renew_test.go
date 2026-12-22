// Portable (no build tag): runs on the box. Option A renewal under the existing CA.
package setup

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

var custodyNames = []string{"ca.pem", "ca-key.pem", "leaf.pem", "leaf-key.pem"}

// renewSlot writes setup's own profile (caTemplate/leafTemplate) the way prepare does, issued at `issued`.
func renewSlot(t *testing.T, issued time.Time) string {
	t.Helper()
	d, e := filepath.EvalSymlinks(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	os.Chmod(d, 0700)
	caKey, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	leafKey, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	s1, _ := randomSerial()
	s2, _ := randomSerial()
	ca, leaf := caTemplate(s1, issued), leafTemplate(s2, issued)
	caDER, e := x509.CreateCertificate(rand.Reader, ca, ca, &caKey.PublicKey, caKey)
	if e != nil {
		t.Fatal(e)
	}
	leafDER, e := x509.CreateCertificate(rand.Reader, leaf, ca, &leafKey.PublicKey, caKey)
	if e != nil {
		t.Fatal(e)
	}
	ck, _ := x509.MarshalPKCS8PrivateKey(caKey)
	lk, _ := x509.MarshalPKCS8PrivateKey(leafKey)
	for n, b := range map[string][]byte{"ca.pem": pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER}), "leaf.pem": pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: leafDER}), "ca-key.pem": pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: ck}), "leaf-key.pem": pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: lk})} {
		if os.WriteFile(filepath.Join(d, n), b, 0600) != nil {
			t.Fatal("fixture")
		}
	}
	os.WriteFile(filepath.Join(d, "bundle.json"), []byte(`{"fixture":"bundle bytes stand in for the hashed record"}`), 0600)
	return d
}

func snapshot(t *testing.T, d string) map[string][]byte {
	out := map[string][]byte{}
	for _, n := range append(append([]string{}, custodyNames...), "bundle.json") {
		b, e := os.ReadFile(filepath.Join(d, n))
		if e != nil {
			t.Fatal(e)
		}
		out[n] = b
	}
	return out
}

func pair(t *testing.T, d, certName, keyName string) (tls.Certificate, *x509.Certificate) {
	t.Helper()
	var certPEM, keyPEM []byte
	if keyName == "" {
		b, e := os.ReadFile(filepath.Join(d, certName))
		if e != nil {
			t.Fatal(e)
		}
		p, rest := pem.Decode(b)
		k, tail := pem.Decode(rest)
		if p == nil || k == nil || p.Type != "CERTIFICATE" || k.Type != "PRIVATE KEY" || len(bytes.TrimSpace(tail)) != 0 {
			t.Fatal("renewal file must be exactly one certificate then one key")
		}
		certPEM, keyPEM = pem.EncodeToMemory(p), pem.EncodeToMemory(k)
	} else {
		certPEM, _ = os.ReadFile(filepath.Join(d, certName))
		keyPEM, _ = os.ReadFile(filepath.Join(d, keyName))
	}
	c, e := tls.X509KeyPair(certPEM, keyPEM)
	if e != nil {
		t.Fatal(e)
	}
	leaf, _ := x509.ParseCertificate(c.Certificate[0])
	return c, leaf
}

func caPin(t *testing.T, d string) string {
	b, _ := os.ReadFile(filepath.Join(d, "ca.pem"))
	p, _ := pem.Decode(b)
	c, e := x509.ParseCertificate(p.Bytes)
	if e != nil {
		t.Fatal(e)
	}
	sum := sha256.Sum256(c.RawSubjectPublicKeyInfo)
	return "sha256:" + hex.EncodeToString(sum[:])
}

func TestRenewLeafSameCASameProfileOriginalsUntouched(t *testing.T) {
	issued := time.Now().Add(-61 * 24 * time.Hour)
	d := renewSlot(t, issued)
	before, pin := snapshot(t, d), caPin(t, d)
	now := time.Now()
	if e := RenewLeaf(d, now); e != nil {
		t.Fatal(e)
	}
	after := snapshot(t, d)
	for n := range before {
		if !bytes.Equal(before[n], after[n]) {
			t.Fatalf("%s changed: renewal must leave CA, original leaf and bundle.json byte-identical", n)
		}
	}
	if caPin(t, d) != pin {
		t.Fatal("CA SPKI pin changed")
	}
	_, original := pair(t, d, "leaf.pem", "leaf-key.pem")
	renewed, leaf := pair(t, d, LeafRenewalName, "")
	ca, _ := pem.Decode(before["ca.pem"])
	root, _ := x509.ParseCertificate(ca.Bytes)
	pool := x509.NewCertPool()
	pool.AddCert(root)
	if _, e := leaf.Verify(x509.VerifyOptions{DNSName: leafHost, Roots: pool, KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}); e != nil {
		t.Fatal("renewed leaf must chain to the same CA root:", e)
	}
	if leaf.IsCA || len(leaf.DNSNames) != 1 || leaf.DNSNames[0] != leafHost || len(leaf.IPAddresses) != 0 || leaf.KeyUsage != original.KeyUsage || len(leaf.ExtKeyUsage) != 1 || leaf.ExtKeyUsage[0] != x509.ExtKeyUsageServerAuth || leaf.Subject.CommonName != original.Subject.CommonName {
		t.Fatal("renewed leaf profile differs from setup's")
	}
	if leaf.NotAfter.Sub(leaf.NotBefore) != 90*24*time.Hour+5*time.Minute || !leaf.NotAfter.After(original.NotAfter) || leaf.SerialNumber.Cmp(original.SerialNumber) == 0 {
		t.Fatal("renewed validity/serial")
	}
	if bytes.Equal(leaf.RawSubjectPublicKeyInfo, original.RawSubjectPublicKeyInfo) || renewed.PrivateKey == nil {
		t.Fatal("renewal must use a fresh leaf key")
	}
	st, _ := os.Lstat(filepath.Join(d, LeafRenewalName))
	if st.Mode().Perm() != 0600 || !ownedPrivate(st, false) {
		t.Fatal("renewal file must be 0600 like setup's key files")
	}
	if _, e := os.Lstat(filepath.Join(d, LeafRenewalTemp)); !errors.Is(e, os.ErrNotExist) {
		t.Fatal("temp left behind")
	}
	// A second renewal replaces the pair atomically and again leaves the originals alone.
	if e := RenewLeaf(d, now.Add(time.Hour)); e != nil {
		t.Fatal(e)
	}
	_, second := pair(t, d, LeafRenewalName, "")
	if second.SerialNumber.Cmp(leaf.SerialNumber) == 0 {
		t.Fatal("second renewal did not replace the pair")
	}
}

// The phone shim pins the issuer's SPKI, sends SNI zeroos.home.arpa and requires TLS 1.3 with [leaf, CA].
func pinnedClient(pin string) *tls.Config {
	return &tls.Config{ServerName: leafHost, MinVersion: tls.VersionTLS13, InsecureSkipVerify: true, VerifyPeerCertificate: func(raw [][]byte, _ [][]*x509.Certificate) error {
		if len(raw) != 2 {
			return errors.New("chain must be [leaf, CA]")
		}
		leaf, e1 := x509.ParseCertificate(raw[0])
		ca, e2 := x509.ParseCertificate(raw[1])
		if e1 != nil || e2 != nil {
			return errors.New("parse")
		}
		sum := sha256.Sum256(ca.RawSubjectPublicKeyInfo)
		if "sha256:"+hex.EncodeToString(sum[:]) != pin {
			return errors.New("pin")
		}
		pool := x509.NewCertPool()
		pool.AddCert(ca)
		_, e := leaf.Verify(x509.VerifyOptions{DNSName: leafHost, Roots: pool, KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}})
		return e
	}}
}

// net.Pipe only: no listener, no port.
func handshake(t *testing.T, server *tls.Config, client *tls.Config) *x509.Certificate {
	t.Helper()
	a, b := net.Pipe()
	defer a.Close()
	defer b.Close()
	done := make(chan error, 1)
	go func() { done <- tls.Server(a, server).Handshake() }()
	c := tls.Client(b, client)
	if e := c.Handshake(); e != nil {
		t.Fatal("client handshake:", e)
	}
	if e := <-done; e != nil {
		t.Fatal("server handshake:", e)
	}
	return c.ConnectionState().PeerCertificates[0]
}

func TestRenewAndReconnectWithSamePinNoReinvite(t *testing.T) {
	d := renewSlot(t, time.Now().Add(-75*24*time.Hour))
	pin := caPin(t, d)
	caPEM, _ := os.ReadFile(filepath.Join(d, "ca.pem"))
	caBlock, _ := pem.Decode(caPEM)
	serve := func(c tls.Certificate) *tls.Certificate {
		c.Certificate = append(c.Certificate, caBlock.Bytes)
		return &c
	}
	first, original := pair(t, d, "leaf.pem", "leaf-key.pem")
	var current atomic.Pointer[tls.Certificate]
	current.Store(serve(first))
	server := &tls.Config{MinVersion: tls.VersionTLS13, GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return current.Load(), nil }}
	client := pinnedClient(pin) // the enrolled phone's state: only the CA pin, never touched below
	if got := handshake(t, server, client); got.SerialNumber.Cmp(original.SerialNumber) != 0 {
		t.Fatal("first connection must see the original leaf")
	}
	if e := RenewLeaf(d, time.Now()); e != nil {
		t.Fatal(e)
	}
	renewed, leaf := pair(t, d, LeafRenewalName, "")
	current.Store(serve(renewed)) // hot swap: the same server config, no restart
	got := handshake(t, server, client)
	if got.SerialNumber.Cmp(leaf.SerialNumber) != 0 || got.SerialNumber.Cmp(original.SerialNumber) == 0 {
		t.Fatal("reconnect must see the renewed leaf")
	}
	if caPin(t, d) != pin {
		t.Fatal("pin changed")
	}
	// Control: a leaf from a different CA is refused by the same pinned client.
	other := renewSlot(t, time.Now())
	foreign, _ := pair(t, other, "leaf.pem", "leaf-key.pem")
	otherCA, _ := os.ReadFile(filepath.Join(other, "ca.pem"))
	ob, _ := pem.Decode(otherCA)
	foreign.Certificate = append(foreign.Certificate, ob.Bytes)
	current.Store(&foreign)
	a, b := net.Pipe()
	go func() { tls.Server(a, server).Handshake(); a.Close() }()
	if tls.Client(b, client).Handshake() == nil {
		t.Fatal("a leaf under another CA must not pass the pin")
	}
	b.Close()
}

func TestRenewLeafRefusesWithoutWritingAndNeverPrintsKeys(t *testing.T) {
	for _, mode := range []string{"ca-key-mode", "ca-key-mismatch", "missing-ca-key", "dir-mode", "foreign-leaf", "expired-ca", "temp-symlink"} {
		t.Run(mode, func(t *testing.T) {
			d := renewSlot(t, time.Now().Add(-70*24*time.Hour))
			now := time.Now()
			switch mode {
			case "ca-key-mode":
				os.Chmod(filepath.Join(d, "ca-key.pem"), 0644)
			case "ca-key-mismatch":
				o := renewSlot(t, time.Now())
				b, _ := os.ReadFile(filepath.Join(o, "ca-key.pem"))
				os.WriteFile(filepath.Join(d, "ca-key.pem"), b, 0600)
			case "missing-ca-key":
				os.Remove(filepath.Join(d, "ca-key.pem"))
			case "dir-mode":
				os.Chmod(d, 0755)
			case "foreign-leaf":
				o := renewSlot(t, time.Now())
				b, _ := os.ReadFile(filepath.Join(o, "leaf.pem"))
				os.WriteFile(filepath.Join(d, "leaf.pem"), b, 0600)
			case "expired-ca":
				now = now.Add(3651 * 24 * time.Hour)
			case "temp-symlink":
				os.Symlink(filepath.Join(d, "ca-key.pem"), filepath.Join(d, LeafRenewalTemp))
			}
			before := map[string][]byte{}
			for _, n := range custodyNames {
				before[n], _ = os.ReadFile(filepath.Join(d, n))
			}
			e := RenewLeaf(d, now)
			if e == nil {
				t.Fatal("renewal accepted invalid custody")
			}
			if strings.Contains(e.Error(), "PRIVATE") || strings.Contains(e.Error(), "BEGIN") || e.Error() != renewUnavailable.Error() {
				t.Fatal("error text must be the fixed refusal only")
			}
			if _, se := os.Lstat(filepath.Join(d, LeafRenewalName)); !errors.Is(se, os.ErrNotExist) {
				t.Fatal("refusal wrote a renewal")
			}
			for _, n := range custodyNames {
				after, _ := os.ReadFile(filepath.Join(d, n))
				if !bytes.Equal(before[n], after) {
					t.Fatal(n + " changed on refusal")
				}
			}
		})
	}
}

// D-2: an expired or not-yet-valid renewal from this CA (Mac off past its end, clock steps) is replaced in place,
// any number of times. Nothing is moved aside and no other file appears in the slot.
func TestRenewLeafReplacesStaleRenewalsRepeatedly(t *testing.T) {
	start := time.Now()
	d := renewSlot(t, start.Add(-70*24*time.Hour))
	before := snapshot(t, d)
	var serials []string
	for i, at := range []time.Time{start, start.Add(100 * 24 * time.Hour), start.Add(200 * 24 * time.Hour), start.Add(300 * 24 * time.Hour), start.Add(400 * 24 * time.Hour), start.Add(500 * 24 * time.Hour), start.Add(120 * 24 * time.Hour)} {
		if e := RenewLeaf(d, at); e != nil {
			t.Fatalf("cycle %d: a stale renewal from this CA must be replaced: %v", i, e)
		}
		_, leaf := pair(t, d, LeafRenewalName, "")
		if at.Before(leaf.NotBefore) || !at.Before(leaf.NotAfter) {
			t.Fatalf("cycle %d: new leaf not valid at its issue time", i)
		}
		serials = append(serials, leaf.SerialNumber.String())
	}
	for i := 1; i < len(serials); i++ {
		if serials[i] == serials[i-1] {
			t.Fatal("each cycle installs a fresh leaf")
		}
	}
	names, _ := os.ReadDir(d)
	if len(names) != 6 {
		t.Fatalf("only the setup files and one renewal may exist, got %d entries", len(names))
	}
	after := snapshot(t, d)
	for n := range before {
		if !bytes.Equal(before[n], after[n]) {
			t.Fatal(n + " changed")
		}
	}
}

// D-2: a tampered or invalid renewal is evidence and is never overwritten by the helper.
func TestRenewLeafNeverOverwritesABadRenewal(t *testing.T) {
	for _, kind := range []string{"wrong-key", "foreign-ca", "ca-certificate", "mode-0400", "hardlink", "garbage", "cert-only"} {
		t.Run(kind, func(t *testing.T) {
			d := renewSlot(t, time.Now().Add(-70*24*time.Hour))
			final := filepath.Join(d, LeafRenewalName)
			if RenewLeaf(d, time.Now()) != nil {
				t.Fatal("fixture renewal")
			}
			good, _ := os.ReadFile(final)
			p, _ := pem.Decode(good)
			switch kind {
			case "wrong-key":
				other, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
				ok, _ := x509.MarshalPKCS8PrivateKey(other)
				os.WriteFile(final, append(pem.EncodeToMemory(p), pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: ok})...), 0600)
			case "foreign-ca":
				o := renewSlot(t, time.Now().Add(-70*24*time.Hour))
				RenewLeaf(o, time.Now())
				b, _ := os.ReadFile(filepath.Join(o, LeafRenewalName))
				os.WriteFile(final, b, 0600)
			case "ca-certificate":
				ca, _ := os.ReadFile(filepath.Join(d, "ca.pem"))
				ck, _ := os.ReadFile(filepath.Join(d, "ca-key.pem"))
				os.WriteFile(final, append(ca, ck...), 0600)
			case "mode-0400":
				os.Chmod(final, 0400)
			case "hardlink":
				os.Remove(final)
				os.Link(filepath.Join(d, "leaf-key.pem"), final)
			case "garbage":
				os.WriteFile(final, []byte("not a pair\n"), 0600)
			case "cert-only":
				os.WriteFile(final, pem.EncodeToMemory(p), 0600)
			}
			planted, _ := os.ReadFile(final)
			st0, _ := os.Lstat(final)
			if e := RenewLeaf(d, time.Now().Add(100*24*time.Hour)); e == nil || e.Error() != renewUnavailable.Error() {
				t.Fatal("a bad renewal must refuse with the fixed error")
			}
			after, _ := os.ReadFile(final)
			st1, _ := os.Lstat(final)
			if !bytes.Equal(planted, after) || !os.SameFile(st0, st1) {
				t.Fatal("a bad renewal was overwritten")
			}
		})
	}
}
