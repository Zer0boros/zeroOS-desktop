//go:build darwin

package service

import (
	"bytes"
	"os"
	"path/filepath"
	"tailscale.com/ipn/store"
	"testing"
)

func TestCaptureStateCopiesOnlyVerifiedBytes(t *testing.T) {
	c, _ := stateFixture(t)
	name := filepath.Join(c.Directory, "tailscaled.state")
	expected, err := os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	var capture bytes.Buffer
	guard := filepath.Join(c.Directory, "p3-runtime.lock")
	if err := CaptureState(c, &capture); err == nil || capture.Len() != 0 {
		t.Fatal("capture initialized absent guard file")
	}
	if _, err := os.Lstat(guard); !os.IsNotExist(err) {
		t.Fatal("capture changed source guard state", err)
	}
	if err := CheckState(c); err != nil {
		t.Fatal("fixture guard could not be prepared", err)
	}
	if err := CaptureState(c, &capture); err != nil || !bytes.Equal(expected, capture.Bytes()) {
		t.Fatal("capture differs from validated SDK state", err)
	}
	capture.Reset()
	held, err := openState(c)
	if err != nil {
		t.Fatal(err)
	}
	if err := CaptureState(c, &capture); err == nil || capture.Len() != 0 {
		held.release()
		t.Fatal("capture accepted a running state writer")
	}
	held.release()
	c.Selection.SelfStableID = "other"
	if err := CaptureState(c, &capture); err == nil || capture.Len() != 0 {
		t.Fatal("capture exposed wrong node state")
	}
	after, err := os.ReadFile(name)
	if err != nil || !bytes.Equal(expected, after) {
		t.Fatal("capture altered SDK state", err)
	}
}

func TestCheckStateReadOnly(t *testing.T) {
	c, _ := stateFixture(t)
	name := filepath.Join(c.Directory, "tailscaled.state")
	before, _ := os.ReadFile(name)
	for range 2 {
		if CheckState(c) != nil {
			t.Fatal("check refused")
		}
	}
	after, _ := os.ReadFile(name)
	if !bytes.Equal(before, after) {
		t.Fatal("check wrote SDK state")
	}
	s, err := openState(c)
	if err != nil {
		t.Fatal(err)
	}
	if CheckState(c) == nil {
		t.Fatal("accepted held state")
	}
	s.release()
	c.Selection.SelfStableID = "other"
	if CheckState(c) == nil {
		t.Fatal("wrong self accepted")
	}
	after, _ = os.ReadFile(name)
	if !bytes.Equal(before, after) {
		t.Fatal("refusal wrote SDK state")
	}
}
func TestCheckStateSnapshotDriftNeverInitializes(t *testing.T) {
	for _, mode := range []string{"remove", "empty", "replace", "edit"} {
		t.Run(mode, func(t *testing.T) {
			c, _ := stateFixture(t)
			s, err := readStateSnapshot(c)
			if err != nil {
				t.Fatal(err)
			}
			defer s.held.release()
			name := filepath.Join(c.Directory, "tailscaled.state")
			switch mode {
			case "remove":
				os.Remove(name)
			case "empty":
				os.WriteFile(name, nil, 0600)
			case "replace":
				os.Remove(name)
				os.WriteFile(name, s.raw, 0600)
			case "edit":
				altered := bytes.Clone(s.raw)
				altered[len(altered)-1] = ' '
				os.WriteFile(name, altered, 0600)
			}
			expected, expectedErr := os.ReadFile(name)
			if checkStateSnapshot(c, s) == nil {
				t.Fatal("drift accepted")
			}
			actual, actualErr := os.ReadFile(name)
			if (expectedErr == nil) != (actualErr == nil) || !bytes.Equal(expected, actual) {
				t.Fatal("checker initialized or rewrote state")
			}
		})
	}
}

func TestRuntimeSnapshotDriftNeverInitializes(t *testing.T) {
	for _, mode := range []string{"remove", "empty", "replace", "mode", "parent"} {
		t.Run(mode, func(t *testing.T) {
			c, _ := stateFixture(t)
			s, e := readStateSnapshot(c)
			if e != nil {
				t.Fatal(e)
			}
			name := filepath.Join(c.Directory, "tailscaled.state")
			switch mode {
			case "remove":
				os.Remove(name)
			case "empty":
				os.WriteFile(name, nil, 0600)
			case "replace":
				os.Remove(name)
				os.WriteFile(name, s.raw, 0600)
			case "mode":
				os.Chmod(name, 0644)
			case "parent":
				os.Rename(c.Directory, c.Directory+".moved")
				defer os.RemoveAll(c.Directory + ".moved")
				os.Mkdir(c.Directory, 0700)
				os.WriteFile(name, s.raw, 0600)
			}
			before, beforeErr := os.ReadFile(name)
			if admitted, e := openStateFromSnapshot(c, s); e == nil {
				admitted.release()
				t.Fatal("drift admitted")
			}
			after, afterErr := os.ReadFile(name)
			if (beforeErr == nil) != (afterErr == nil) || !bytes.Equal(before, after) {
				t.Fatal("initializer mutated state")
			}
			if s.held.guard != -1 {
				t.Fatal("failed admission retained lock")
			}
		})
	}
}
func TestSnapshotStorePinnedWriteCompatibility(t *testing.T) {
	c, _ := stateFixture(t)
	s, e := openState(c)
	if e != nil {
		t.Fatal(e)
	}
	if s.store.WriteState("new", []byte("value")) != nil || s.store.WriteState("removed", []byte("gone")) != nil || s.store.WriteState("removed", nil) != nil {
		t.Fatal("write")
	}
	s.release()
	// This read-only constructor control has valid existing nonempty fixture bytes.
	sdk, e := store.NewFileStore(func(string, ...any) {}, filepath.Join(c.Directory, "tailscaled.state"))
	if e != nil {
		t.Fatal(e)
	}
	b, e := sdk.ReadState("new")
	if e != nil || string(b) != "value" {
		t.Fatal("pinned reader compatibility")
	}
	if _, e = sdk.ReadState("removed"); e == nil {
		t.Fatal("delete compatibility")
	}
	reopened, e := openState(c)
	if e != nil {
		t.Fatal(e)
	}
	reopened.release()
}
func TestSnapshotStoreRetainsPinnedWriteErrorSemantics(t *testing.T) {
	c, _ := stateFixture(t)
	s, e := openState(c)
	if e != nil {
		t.Fatal(e)
	}
	defer s.release()
	before, _ := os.ReadFile(filepath.Join(c.Directory, "tailscaled.state"))
	moved := c.Directory + ".held"
	if os.Rename(c.Directory, moved) != nil {
		t.Fatal("move fixture")
	}
	defer os.Rename(moved, c.Directory)
	if s.store.WriteState("new", []byte("value")) == nil {
		t.Fatal("write failure hidden")
	}
	b, e := s.store.ReadState("new")
	if e != nil || string(b) != "value" {
		t.Fatal("upstream cache-before-write changed")
	}
	if s.store.WriteState("new", []byte("value")) != nil {
		t.Fatal("upstream equal retry behavior changed")
	}
	after, _ := os.ReadFile(filepath.Join(moved, "tailscaled.state"))
	if !bytes.Equal(before, after) {
		t.Fatal("failed write changed persisted bytes")
	}
	if _, e = os.Lstat(c.Directory); !os.IsNotExist(e) {
		t.Fatal("write recreated missing directory")
	}
}

func TestSnapshotDisplacedGuardRefusesBothConsumers(t *testing.T) {
	for _, runtime := range []bool{false, true} {
		t.Run(map[bool]string{false: "check", true: "runtime"}[runtime], func(t *testing.T) {
			c, _ := stateFixture(t)
			s, e := readStateSnapshot(c)
			if e != nil {
				t.Fatal(e)
			}
			defer s.held.release()
			lock := filepath.Join(c.Directory, "p3-runtime.lock")
			if os.Rename(lock, lock+".old") != nil || os.WriteFile(lock, nil, 0600) != nil {
				t.Fatal("fixture guard replacement")
			}
			if runtime {
				admitted, e := openStateFromSnapshot(c, s)
				if e == nil {
					admitted.release()
					t.Fatal("runtime adopted displaced lock")
				}
			} else if checkStateSnapshot(c, s) == nil {
				t.Fatal("check adopted displaced lock")
			}
		})
	}
}
