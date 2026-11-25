package main

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"sync"
	"time"
)

// handler answers in front of torlink: proxies to its Node server while it runs, and while it
// doesn't, wakes it and holds every request in a queue until it answers, then sends them on.
type handler struct {
	sup   *supervisor
	proxy *httputil.ReverseProxy
	idle  time.Duration
	busy  func() (bool, error) // whether a download is running; one that is keeps the server up

	mu         sync.Mutex
	lastActive time.Time // last request, or last time a download was seen running
	inflight   int       // requests that count as use, being served or waiting in the queue
	queued     int       // of those, the ones waiting for the server to come up
}

func newHandler(sup *supervisor, backend *url.URL, idle time.Duration, busy func() (bool, error)) *handler {
	proxy := &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(backend)
			r.Out.Host = r.In.Host
			// Pass Caddy's X-Forwarded-* through untouched (Rewrite strips them from the
			// outbound request).
			for _, k := range []string{"X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto"} {
				if v, ok := r.In.Header[k]; ok {
					r.Out.Header[k] = v
				}
			}
		},
		FlushInterval: -1, // stream SSE and file downloads as they come
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			log.Printf("proxy %s %s: %v", r.Method, r.URL.Path, err)
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "torlink did not answer"})
		},
	}
	return &handler{sup: sup, proxy: proxy, idle: idle, busy: busy, lastActive: time.Now()}
}

// httpBusy asks torlink whether a download is running.
func httpBusy(busyURL string) func() (bool, error) {
	client := &http.Client{Timeout: 5 * time.Second}
	return func() (bool, error) {
		res, err := client.Get(busyURL)
		if err != nil {
			return false, err
		}
		defer res.Body.Close()
		if res.StatusCode != http.StatusOK {
			return false, fmt.Errorf("%s answered %s", busyURL, res.Status)
		}
		var body struct {
			Busy bool `json:"busy"`
		}
		if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
			return false, fmt.Errorf("%s: %w", busyURL, err)
		}
		return body.Busy, nil
	}
}

// passive requests come from an open tab on its own: the state stream the web UI keeps open
// (/api/events). They neither wake the server nor count as use, so a forgotten tab doesn't keep
// it up. The UI reopens the stream with a waking request once the tab is used again. Search
// results stream too (/api/search), but someone asked for those, so they wake it.
func passive(r *http.Request) bool {
	return r.URL.Path == "/api/events"
}

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/__wake/status" {
		h.writeStatus(w)
		return
	}

	if passive(r) {
		if h.sup.running() {
			h.proxy.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Retry-After", "30")
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "torlink is asleep"})
		return
	}

	h.begin()
	defer h.end()

	// Asleep (or starting, or stopping): wake it and wait in the queue until it is up.
	if !h.sup.running() {
		n := h.enqueue()
		log.Printf("%s %s waits for the server (%d in the queue)", r.Method, r.URL.Path, n)
		ready := h.sup.start()
		select {
		case <-ready:
			h.dequeue()
		case <-r.Context().Done():
			h.dequeue()
			log.Printf("%s %s: the client gave up while waiting", r.Method, r.URL.Path)
			return
		}
		if !h.sup.running() {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "torlink did not start: " + h.sup.status().Error})
			return
		}
	}
	h.proxy.ServeHTTP(w, r)
}

func (h *handler) writeStatus(w http.ResponseWriter) {
	st := h.sup.status()
	h.mu.Lock()
	idleFor, inflight, queued := time.Since(h.lastActive), h.inflight, h.queued
	h.mu.Unlock()
	body := map[string]any{
		"state":            st.State,
		"idle_timeout_min": int(h.idle.Minutes()),
		"idle_for_seconds": int(idleFor.Seconds()),
		"inflight":         inflight,
		"queued":           queued,
		"started_at":       st.StartedAt,
	}
	if st.Error != "" {
		body["error"] = st.Error
	}
	if st.State == stateFailed || st.State == stateStarting {
		body["log"] = h.sup.logs.String()
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, body)
}

func (h *handler) begin() {
	h.mu.Lock()
	h.inflight++
	h.lastActive = time.Now()
	h.mu.Unlock()
}

func (h *handler) end() {
	h.mu.Lock()
	h.inflight--
	h.lastActive = time.Now()
	h.mu.Unlock()
}

func (h *handler) enqueue() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.queued++
	return h.queued
}

func (h *handler) dequeue() {
	h.mu.Lock()
	h.queued--
	h.mu.Unlock()
}

// idleLocked: nobody is using the server and nobody has for the idle timeout.
func (h *handler) idleLocked(now time.Time) bool {
	return h.inflight == 0 && now.Sub(h.lastActive) >= h.idle
}

// sleepIfIdle stops the server when nobody has used it for the idle timeout and no download is
// running. A running download (or an answer it can't read) counts as use, so the server sleeps a
// full idle timeout after the last download finishes. It decides and marks the server as
// stopping under the same lock begin() takes, so a request that arrives meanwhile either keeps it
// up or finds it stopping and waits for the next start; it is never proxied to a server being
// killed.
func (h *handler) sleepIfIdle(now time.Time) bool {
	h.mu.Lock()
	idle := h.idleLocked(now)
	h.mu.Unlock()
	if !idle || !h.sup.running() {
		return false
	}

	busy, err := h.busy()
	if err != nil {
		log.Printf("could not ask whether a download runs, staying up: %v", err)
	}
	if busy || err != nil {
		h.mu.Lock()
		h.lastActive = now
		h.mu.Unlock()
		return false
	}

	h.mu.Lock()
	if !h.idleLocked(now) { // a request came in while we asked
		h.mu.Unlock()
		return false
	}
	cmd, exited, ok := h.sup.markStopping()
	h.mu.Unlock()
	if ok {
		log.Printf("no use and no downloads for %s: stopping the server", h.idle)
		h.sup.kill(cmd, exited)
	}
	return ok
}

func (h *handler) watchIdle(every time.Duration) {
	for range time.Tick(every) {
		h.sleepIfIdle(time.Now())
	}
}

func writeJSON(w http.ResponseWriter, code int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(body)
}
