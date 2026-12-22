//go:build darwin

package service

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"tailscale.com/ipn"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
	"tailscale.com/types/persist"
	adapter "zeroos.invalid/p3-tsnet-adapter"
)

func jsonBytes(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic("fixture encoding")
	}
	return b
}
func stateFixture(t *testing.T) (Config, map[ipn.StateKey][]byte) {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if os.Chmod(dir, 0700) != nil {
		t.Fatal("fixture mode")
	}
	node := key.NewNode()
	machine := key.NewMachine()
	machineBytes, _ := machine.MarshalText()
	c := Config{Selection: adapter.Selection{ServiceID: "srvabcdefghijklmnop", TailnetID: "tailnet-fixture", SelfStableID: "server-fixture", SelfKey: node.Public(), UnixPath: "/private/tmp/control.sock"}, Directory: dir, Hostname: "p3-fixture", ControlURL: HostedControlURL}
	prefs := ipn.NewPrefs()
	prefs.ControlURL = HostedControlURL
	prefs.Persist = &persist.Persist{PrivateNodeKey: node, NodeID: tailcfg.StableNodeID(c.Selection.SelfStableID)}
	profile := ipn.LoginProfile{ID: "test", Key: "profile-test", NodeID: tailcfg.StableNodeID(c.Selection.SelfStableID), ControlURL: HostedControlURL}
	data := map[ipn.StateKey][]byte{ipn.CurrentProfileStateKey: []byte(profile.Key), ipn.KnownProfilesStateKey: jsonBytes(map[ipn.ProfileID]ipn.LoginProfile{profile.ID: profile}), profile.Key: jsonBytes(prefs), ipn.MachineKeyStateKey: machineBytes}
	saveState(t, c, data)
	return c, data
}
func saveState(t *testing.T, c Config, data map[ipn.StateKey][]byte) {
	t.Helper()
	if os.WriteFile(filepath.Join(c.Directory, "tailscaled.state"), jsonBytes(data), 0600) != nil {
		t.Fatal("fixture write")
	}
}
func TestExistingState(t *testing.T) {
	c, _ := stateFixture(t)
	s, err := openState(c)
	if err != nil {
		t.Fatal("valid state refused", err)
	}
	if _, err := openState(c); err == nil {
		t.Fatal("second writer accepted")
	}
	if s.store.WriteState("fixture-probe", []byte("synthetic")) != nil {
		t.Fatal("SDK write")
	}
	s.release()
	again, err := openState(c)
	if err != nil {
		t.Fatal("SDK store reopen", err)
	}
	defer again.release()
	b, err := again.store.ReadState("fixture-probe")
	if err != nil || !bytes.Equal(b, []byte("synthetic")) {
		t.Fatal("SDK persistence")
	}
	other, _ := stateFixture(t)
	independent, err := openState(other)
	if err != nil {
		t.Fatal("different directory blocked")
	}
	independent.release()
}
func TestStateIdentityRefusals(t *testing.T) {
	cases := map[string]func(Config, map[ipn.StateKey][]byte){
		"missing-current":  func(_ Config, d map[ipn.StateKey][]byte) { delete(d, ipn.CurrentProfileStateKey) },
		"unknown-current":  func(_ Config, d map[ipn.StateKey][]byte) { d[ipn.CurrentProfileStateKey] = []byte("unknown") },
		"missing-profiles": func(_ Config, d map[ipn.StateKey][]byte) { delete(d, ipn.KnownProfilesStateKey) },
		"invalid-profiles": func(_ Config, d map[ipn.StateKey][]byte) { d[ipn.KnownProfilesStateKey] = []byte("{") },
		"missing-prefs":    func(_ Config, d map[ipn.StateKey][]byte) { delete(d, "profile-test") },
		"empty-prefs":      func(_ Config, d map[ipn.StateKey][]byte) { d["profile-test"] = nil },
		"invalid-prefs":    func(_ Config, d map[ipn.StateKey][]byte) { d["profile-test"] = []byte("{") },
		"missing-machine":  func(_ Config, d map[ipn.StateKey][]byte) { delete(d, ipn.MachineKeyStateKey) },
		"invalid-machine":  func(_ Config, d map[ipn.StateKey][]byte) { d[ipn.MachineKeyStateKey] = []byte("invalid") },
		"zero-machine": func(_ Config, d map[ipn.StateKey][]byte) {
			var k key.MachinePrivate
			d[ipn.MachineKeyStateKey], _ = k.MarshalText()
		},
	}
	for _, name := range []string{"logged-out", "wrong-node", "wrong-id", "wrong-control", "missing-persist", "attestation"} {
		name := name
		cases[name] = func(_ Config, d map[ipn.StateKey][]byte) {
			p := ipn.NewPrefs()
			if ipn.PrefsFromBytes(d["profile-test"], p) != nil {
				panic("fixture")
			}
			switch name {
			case "logged-out":
				p.LoggedOut = true
			case "wrong-node":
				p.Persist.PrivateNodeKey = key.NewNode()
			case "wrong-id":
				p.Persist.NodeID = "other"
			case "wrong-control":
				p.ControlURL = "https://foreign.invalid"
			case "missing-persist":
				p.Persist = nil
			case "attestation":
				var raw map[string]any
				json.Unmarshal(d["profile-test"], &raw)
				raw["Config"].(map[string]any)["AttestationKey"] = map[string]any{"unsupported": true}
				d["profile-test"] = jsonBytes(raw)
				return
			}
			d["profile-test"] = jsonBytes(p)
		}
	}
	for _, name := range []string{"duplicate-profile", "map-id", "profile-node", "profile-user", "profile-control", "profile-cap"} {
		name := name
		cases[name] = func(_ Config, d map[ipn.StateKey][]byte) {
			var p map[ipn.ProfileID]ipn.LoginProfile
			json.Unmarshal(d[ipn.KnownProfilesStateKey], &p)
			v := p["test"]
			switch name {
			case "duplicate-profile":
				p["other"] = v
			case "map-id":
				v.ID = "other"
				p["test"] = v
			case "profile-node":
				v.NodeID = "other"
				p["test"] = v
			case "profile-user":
				v.LocalUserID = "other"
				p["test"] = v
			case "profile-control":
				v.ControlURL = "https://foreign.invalid"
				p["test"] = v
			case "profile-cap":
				for i := range 33 {
					p[ipn.ProfileID(string(rune('a'+i)))] = v
				}
			}
			d[ipn.KnownProfilesStateKey] = jsonBytes(p)
		}
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			c, d := stateFixture(t)
			mutate(c, d)
			saveState(t, c, d)
			name := filepath.Join(c.Directory, "tailscaled.state")
			before, _ := os.ReadFile(name)
			if CheckState(c) == nil {
				t.Fatal("check accepted invalid state/path")
			}
			if s, err := openState(c); err == nil {
				s.release()
				t.Fatal("invalid state accepted")
			}
			after, _ := os.ReadFile(name)
			if !bytes.Equal(before, after) {
				t.Fatal("state changed on refusal")
			}
		})
	}
}
func TestStatePathRefusals(t *testing.T) {
	for _, name := range []string{"missing", "empty", "malformed", "oversize", "symlink", "hardlink", "state-mode", "dir-mode", "dir-symlink", "lock-symlink", "lock-hardlink", "lock-data", "lock-mode"} {
		t.Run(name, func(t *testing.T) {
			c, _ := stateFixture(t)
			file := filepath.Join(c.Directory, "tailscaled.state")
			lock := filepath.Join(c.Directory, "p3-runtime.lock")
			switch name {
			case "missing":
				os.Remove(file)
			case "empty":
				os.WriteFile(file, nil, 0600)
			case "malformed":
				os.WriteFile(file, []byte("{"), 0600)
			case "oversize":
				os.WriteFile(file, make([]byte, MaxState+1), 0600)
			case "symlink":
				os.Rename(file, file+".real")
				os.Symlink(file+".real", file)
			case "hardlink":
				os.Link(file, file+".link")
			case "state-mode":
				os.Chmod(file, 0644)
			case "dir-mode":
				os.Chmod(c.Directory, 0755)
				defer os.Chmod(c.Directory, 0700)
			case "dir-symlink":
				alias := c.Directory + "-alias"
				os.Symlink(c.Directory, alias)
				defer os.Remove(alias)
				c.Directory = alias
			case "lock-symlink":
				os.Symlink(file, lock)
			case "lock-hardlink":
				os.Link(file, lock)
			case "lock-data":
				os.WriteFile(lock, []byte("not-authority"), 0600)
			case "lock-mode":
				os.WriteFile(lock, nil, 0644)
			}
			if CheckState(c) == nil {
				t.Fatal("check accepted invalid state/path")
			}
			if s, err := openState(c); err == nil {
				s.release()
				t.Fatal("invalid path accepted")
			}
		})
	}
}
