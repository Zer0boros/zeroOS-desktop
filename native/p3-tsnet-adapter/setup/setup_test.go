//go:build darwin

package setup

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func slot(t *testing.T) string {
	t.Helper()
	d, e := filepath.EvalSymlinks(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	os.Chmod(d, 0700)
	os.WriteFile(filepath.Join(d, "intent.json"), []byte(`{"schema":1,"storeId":"store-fixture","serverId":"srvabcdefghijklmnop","generation":"12345678-1234-4123-8123-123456789abc"}`), 0600)
	return d
}
func request(d string) []byte {
	b, _ := json.Marshal(map[string]string{"operation": "prepare", "directory": d})
	return b
}
func cert(t *testing.T, d, n string) *x509.Certificate {
	t.Helper()
	b, e := os.ReadFile(filepath.Join(d, n))
	if e != nil {
		t.Fatal(e)
	}
	p, rest := pem.Decode(b)
	if p == nil || len(rest) != 0 {
		t.Fatal("PEM")
	}
	c, e := x509.ParseCertificate(p.Bytes)
	if e != nil {
		t.Fatal(e)
	}
	return c
}
func TestPrepareActualTrust(t *testing.T) {
	d := slot(t)
	if result, err := Run(bytes.NewReader(request(d))); err != nil || result != "prepared" {
		t.Fatal(result, err)
	}
	ca, leaf := cert(t, d, "ca.pem"), cert(t, d, "leaf.pem")
	if !ca.IsCA || !ca.MaxPathLenZero || ca.MaxPathLen != 0 || ca.KeyUsage != x509.KeyUsageCertSign|x509.KeyUsageCRLSign || ca.CheckSignatureFrom(ca) != nil || leaf.CheckSignatureFrom(ca) != nil || leaf.VerifyHostname("zeroos.home.arpa") != nil {
		t.Fatal("certificate profile")
	}
	if len(leaf.DNSNames) != 1 || len(leaf.IPAddresses) != 0 || len(leaf.ExtKeyUsage) != 1 || leaf.ExtKeyUsage[0] != x509.ExtKeyUsageServerAuth || leaf.KeyUsage != x509.KeyUsageDigitalSignature || leaf.NotAfter.Sub(leaf.NotBefore) != 90*24*time.Hour+5*time.Minute || ca.NotAfter.Sub(ca.NotBefore) != 3650*24*time.Hour+5*time.Minute {
		t.Fatal("validity or SAN")
	}
	for _, n := range []string{"ca-key.pem", "leaf-key.pem"} {
		b, _ := os.ReadFile(filepath.Join(d, n))
		p, _ := pem.Decode(b)
		k, e := x509.ParsePKCS8PrivateKey(p.Bytes)
		if e != nil {
			t.Fatal(e)
		}
		if _, ok := k.(*ecdsa.PrivateKey); !ok {
			t.Fatal("key type")
		}
		st, _ := os.Lstat(filepath.Join(d, n))
		if st.Mode().Perm() != 0600 {
			t.Fatal("key mode")
		}
	}
	before, _ := os.ReadFile(filepath.Join(d, "ca.pem"))
	if _, e := Run(bytes.NewReader(request(d))); e == nil {
		t.Fatal("repeat accepted")
	}
	after, _ := os.ReadFile(filepath.Join(d, "ca.pem"))
	if !bytes.Equal(before, after) {
		t.Fatal("trust regenerated")
	}
}
func TestSetupClosedInputsAndCustody(t *testing.T) {
	for _, raw := range []string{`{}`, `{"operation":"other"}`, `{"operation":"prepare","directory":"/tmp","directory":"/tmp"}`, `{"operation":"prepare","directory":"/tmp","authKey":"secret"}`, string(make([]byte, 8193))} {
		if _, e := Run(bytes.NewBufferString(raw)); e == nil {
			t.Fatal("bad input accepted")
		}
	}
	for _, mode := range []string{"dir-mode", "intent-mode", "intent-link", "intent-hardlink", "unknown-entry", "partial", "intent-extra", "intent-duplicate"} {
		t.Run(mode, func(t *testing.T) {
			d := slot(t)
			n := filepath.Join(d, "intent.json")
			switch mode {
			case "dir-mode":
				os.Chmod(d, 0755)
			case "intent-mode":
				os.Chmod(n, 0644)
			case "intent-link":
				os.Rename(n, n+".real")
				os.Symlink(n+".real", n)
			case "intent-hardlink":
				os.Link(n, n+".copy")
			case "unknown-entry":
				os.WriteFile(filepath.Join(d, "unknown"), nil, 0600)
			case "partial":
				os.WriteFile(filepath.Join(d, "leaf.pem"), nil, 0600)
			case "intent-extra":
				os.WriteFile(n, []byte(`{"schema":1,"storeId":"s","serverId":"srvabcdefghijklmnop","generation":"12345678-1234-4123-8123-123456789abc","extra":0}`), 0600)
			case "intent-duplicate":
				os.WriteFile(n, []byte(`{"schema":1,"schema":1}`), 0600)
			}
			if _, e := Run(bytes.NewReader(request(d))); e == nil {
				t.Fatal("invalid custody accepted")
			}
			if _, e := os.Lstat(filepath.Join(d, "ca.pem")); e == nil {
				t.Fatal("wrote before validation")
			}
		})
	}
}

func TestStoreIDMatchesExistingIdentityTextBound(t *testing.T) {
	for _, tc := range []struct {
		name, id string
		valid    bool
	}{
		{"unicode-spaces", "store café / β", true}, {"ascii80", strings.Repeat("x", 80), true}, {"ascii81", strings.Repeat("x", 81), false},
		{"bmp80", strings.Repeat("é", 80), true}, {"supplementary40", strings.Repeat("😀", 40), true}, {"supplementary41", strings.Repeat("😀", 41), false}, {"control", " \x00\n ", true}, {"empty", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := slot(t)
			raw, _ := json.Marshal(map[string]any{"schema": 1, "storeId": tc.id, "serverId": "srvabcdefghijklmnop", "generation": "12345678-1234-4123-8123-123456789abc"})
			if os.WriteFile(filepath.Join(d, "intent.json"), raw, 0600) != nil {
				t.Fatal("fixture")
			}
			_, e := Run(bytes.NewReader(request(d)))
			if (e == nil) != tc.valid {
				t.Fatalf("acceptance differs: valid=%v error=%v", tc.valid, e)
			}
			if !tc.valid {
				if _, e := os.Lstat(filepath.Join(d, "ca.pem")); !os.IsNotExist(e) {
					t.Fatal("invalid ID wrote material")
				}
			}
		})
	}
}
