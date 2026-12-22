//go:build darwin

// Local setup only. No networking, auth key or environment-selected behavior.
package main

import (
	"fmt"
	"os"
	"syscall"

	"zeroos.invalid/p3-tsnet-adapter/setup"
)

func main() {
	if len(os.Args) != 1 {
		fmt.Println("unavailable")
		os.Exit(2)
	}
	var result string
	var err error
	output := os.NewFile(3, "capture")
	if validCaptureDescriptor(output) {
		defer output.Close()
		result, err = setup.RunWithCapture(os.Stdin, output)
	} else {
		result, err = setup.Run(os.Stdin)
	}
	if err != nil {
		fmt.Println("unavailable")
		os.Exit(2)
	}
	fmt.Println(result)
}

func validCaptureDescriptor(output *os.File) bool {
	if output == nil {
		return false
	}
	info, err := output.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || info.Size() != 0 {
		return false
	}
	identity, ok := info.Sys().(*syscall.Stat_t)
	return ok && identity.Uid == uint32(os.Getuid()) && identity.Nlink == 1
}
