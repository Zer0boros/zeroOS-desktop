//go:build darwin && ts_omit_logtail && ts_omit_peerapiserver

// Normal existing-state service only. No first enrollment or fallback mode.
package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"
	"tailscale.com/ipn"
	adapter "zeroos.invalid/p3-tsnet-adapter"
	"zeroos.invalid/p3-tsnet-adapter/edge"
	"zeroos.invalid/p3-tsnet-adapter/service"
)

func main() {
	// M2: final exit codes are adapter.Code (0, 10-23); 1 and 2 are unused.
	if len(os.Args) != 2 {
		os.Exit(int(adapter.CodeConfig))
	}
	// fd 4 missing or not a socket fails closed: never run without the parent.
	parent, err := service.ParentChannel(os.NewFile(4, "p3-parent"))
	if err != nil {
		os.Exit(int(adapter.CodeParentChannel))
	}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	runner := service.NewRunner(func(c service.Config, s ipn.StateStore) (adapter.Runtime, error) {
		return edge.New(c.Selection, edge.Config{Directory: c.Directory, Hostname: c.Hostname, ControlURL: c.ControlURL, Store: s})
	})
	code := runner.RunCode(ctx, parent, os.Args[1])
	cancel()
	os.Exit(int(code))
}
