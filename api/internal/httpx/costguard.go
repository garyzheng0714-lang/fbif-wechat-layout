package httpx

import (
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"
)

const defaultMaxRateWindows = 4096

type CostGuardReason uint8

const (
	CostGuardAllowed CostGuardReason = iota
	CostGuardRateLimited
	CostGuardBusy
)

type rateWindow struct {
	started time.Time
	count   int
}

type CostGuard struct {
	mu         sync.Mutex
	limit      int
	window     time.Duration
	windows    map[string]rateWindow
	maxWindows int
	concurrent chan struct{}
}

func NewCostGuard(limit int, window time.Duration, maxConcurrent int) *CostGuard {
	if limit < 1 {
		limit = 1
	}
	if window <= 0 {
		window = time.Minute
	}
	if maxConcurrent < 1 {
		maxConcurrent = 1
	}
	return &CostGuard{
		limit:      limit,
		window:     window,
		windows:    make(map[string]rateWindow),
		maxWindows: defaultMaxRateWindows,
		concurrent: make(chan struct{}, maxConcurrent),
	}
}

func (g *CostGuard) Acquire(key string, now time.Time) (func(), CostGuardReason) {
	select {
	case g.concurrent <- struct{}{}:
	default:
		return nil, CostGuardBusy
	}

	g.mu.Lock()
	if len(g.windows) >= g.maxWindows {
		g.pruneExpiredLocked(now)
	}
	entry, exists := g.windows[key]
	if exists && (now.Sub(entry.started) >= g.window || now.Before(entry.started)) {
		delete(g.windows, key)
		entry = rateWindow{}
		exists = false
	}
	if !exists && len(g.windows) >= g.maxWindows {
		g.mu.Unlock()
		<-g.concurrent
		return nil, CostGuardRateLimited
	}
	if !exists {
		entry = rateWindow{started: now}
	}
	if entry.count >= g.limit {
		g.mu.Unlock()
		<-g.concurrent
		return nil, CostGuardRateLimited
	}
	entry.count++
	g.windows[key] = entry
	g.mu.Unlock()

	var once sync.Once
	return func() {
		once.Do(func() { <-g.concurrent })
	}, CostGuardAllowed
}

func (g *CostGuard) pruneExpiredLocked(now time.Time) {
	for candidate, candidateWindow := range g.windows {
		if now.Before(candidateWindow.started) || now.Sub(candidateWindow.started) >= g.window {
			delete(g.windows, candidate)
		}
	}
}

func ClientKey(r *http.Request) string {
	remoteHost := r.RemoteAddr
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		remoteHost = host
	}
	remoteHost = strings.TrimSpace(remoteHost)

	if addr, err := netip.ParseAddr(strings.Trim(remoteHost, "[]")); err == nil && addr.IsLoopback() {
		if forwarded := lastForwardedIP(r.Header.Get("X-Forwarded-For")); forwarded != "" {
			return forwarded
		}
	}
	if remoteHost == "" {
		return "unknown"
	}
	return remoteHost
}

func lastForwardedIP(raw string) string {
	candidates := strings.Split(raw, ",")
	for i := len(candidates) - 1; i >= 0; i-- {
		addr, err := netip.ParseAddr(strings.TrimSpace(candidates[i]))
		if err == nil && addr.IsValid() && !addr.IsUnspecified() {
			return addr.Unmap().String()
		}
	}
	return ""
}
