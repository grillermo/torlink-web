// torlink-wake answers torlink.chiq.me in front of torlink's Node server and starts that server
// only when a request comes in. Requests that arrive while it is asleep wait in a queue and go
// through as soon as it answers. Once nobody has used it for a while (15 minutes by default) and
// no download is running, it stops Node again; the next request starts it anew, and torlink
// restores its queue and seeds from disk.
//
//	torlink-wake -listen 127.0.0.1:5173 -backend http://127.0.0.1:5174 -idle 15m -- env TORLINK_PORT=5174 node dist/index.js
package main

import (
	"flag"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"
)

func main() {
	listen := flag.String("listen", "127.0.0.1:5173", "address to answer on")
	backendFlag := flag.String("backend", "http://127.0.0.1:5174", "where torlink's server listens (its TORLINK_PORT)")
	busyPath := flag.String("busy", "/api/busy", `path that answers {"busy": true} while a download runs; also the health check`)
	idle := flag.Duration("idle", 15*time.Minute, "stop the server after this long without use and without a running download")
	readyTimeout := flag.Duration("ready-timeout", 2*time.Minute, "give up on a start that takes longer than this")
	dir := flag.String("dir", ".", "directory to run the command in")
	flag.Parse()
	command := flag.Args()
	if len(command) == 0 {
		fmt.Fprintln(os.Stderr, "usage: torlink-wake [flags] -- <command to start the server>")
		os.Exit(2)
	}
	log.SetFlags(log.LstdFlags)

	backend, err := url.Parse(*backendFlag)
	if err != nil || backend.Host == "" {
		log.Fatalf("bad -backend %q", *backendFlag)
	}
	absDir, err := filepath.Abs(*dir)
	if err != nil {
		log.Fatal(err)
	}
	busyURL := backend.JoinPath(*busyPath).String()
	sup := newSupervisor(command, absDir, os.Environ(), busyURL, *readyTimeout, newRingLog(40))
	h := newHandler(sup, backend, *idle, httpBusy(busyURL))
	go h.watchIdle(30 * time.Second)

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	go func() {
		sig := <-signals
		log.Printf("%s: stopping the server and exiting", sig)
		sup.shutdown()
		os.Exit(0)
	}()

	log.Printf("answering on http://%s, torlink on %s when woken, asleep after %s without use or downloads", *listen, backend, *idle)
	log.Fatal(http.ListenAndServe(*listen, h))
}
