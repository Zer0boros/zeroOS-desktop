//go:build darwin && ts_omit_logtail && ts_omit_peerapiserver

// Dedicated one-shot supplied-key enrollment. No listener or normal-service mode.
package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"
	"zeroos.invalid/p3-tsnet-adapter/edge"
	"zeroos.invalid/p3-tsnet-adapter/service"
)

func main() {
	if len(os.Args) != 1 {
		os.Exit(2)
	}
	parent, e := service.ParentChannel(os.NewFile(4, "p3-enrollment-parent"))
	if e != nil {
		os.Exit(2)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	if service.NewEnrollmentRunner(edge.NewEnrollment).Run(ctx, parent) != nil {
		os.Exit(2)
	}
}
