package httpx

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestSameOriginAndSitePaths(t *testing.T) {
	t.Parallel()
	req := httptest.NewRequest(http.MethodPost, "https://work.fbif.com/api/test", nil)
	req.Host = "work.fbif.com"
	req.Header.Set("X-Forwarded-Proto", "https")
	req.Header.Set("Origin", "https://work.fbif.com")
	if !SameOrigin(req) {
		t.Fatal("matching Origin should pass SameOrigin")
	}
	req.Header.Set("Origin", "https://evil.example")
	if SameOrigin(req) {
		t.Fatal("mismatched Origin must fail SameOrigin")
	}

	req.Header.Set(ForwardedPrefixHeader, "/layout")
	if got := SitePath(req, "/auth/login"); got != "/layout/auth/login" {
		t.Fatalf("SitePath=%q", got)
	}
	req.Header.Set(ForwardedPrefixHeader, "/bad/prefix")
	if got := SiteBase(req); got != "/" {
		t.Fatalf("invalid prefix must fall back to root, got %q", got)
	}
}

func TestLinkSignatureAndCostGuard(t *testing.T) {
	t.Parallel()
	if LinkSignature("", "preview", "1") != "" {
		t.Fatal("empty secret must return empty signature")
	}
	s1 := LinkSignature("sec", "preview", "1")
	s2 := LinkSignature("sec", "other", "1")
	if s1 == "" || s1 == s2 {
		t.Fatalf("distinct purposes must produce distinct signatures: %q vs %q", s1, s2)
	}

	g := NewCostGuard(2, time.Minute, 1)
	now := time.Now()
	rel1, r1 := g.Acquire("k", now)
	if r1 != CostGuardAllowed {
		t.Fatalf("first acquire=%v", r1)
	}
	if _, rBusy := g.Acquire("k", now); rBusy != CostGuardBusy {
		t.Fatalf("second concurrent acquire should be busy, got %v", rBusy)
	}
	rel1()
	rel2, r2 := g.Acquire("k", now)
	if r2 != CostGuardAllowed {
		t.Fatalf("second acquire=%v", r2)
	}
	rel2()
	if _, rLimit := g.Acquire("k", now); rLimit != CostGuardRateLimited {
		t.Fatalf("third acquire should be rate-limited, got %v", rLimit)
	}
}

func TestCostGuardBoundsClientWindowMemory(t *testing.T) {
	t.Parallel()
	guard := NewCostGuard(10, time.Minute, 1)
	guard.maxWindows = 2
	now := time.Unix(100, 0)

	for _, key := range []string{"client-a", "client-b"} {
		release, reason := guard.Acquire(key, now)
		if release == nil || reason != CostGuardAllowed {
			t.Fatalf("acquire %s = (release=%t, reason=%v)", key, release != nil, reason)
		}
		release()
	}
	if release, reason := guard.Acquire("client-c", now); release != nil || reason != CostGuardRateLimited {
		t.Fatalf("overflow acquire = (release=%t, reason=%v), want fail-closed rate limit", release != nil, reason)
	}
	if got := len(guard.windows); got != guard.maxWindows {
		t.Fatalf("window map length = %d, want %d", got, guard.maxWindows)
	}
	release, reason := guard.Acquire("client-c", now.Add(2*time.Minute))
	if release == nil || reason != CostGuardAllowed {
		t.Fatalf("post-expiry acquire = (release=%t, reason=%v)", release != nil, reason)
	}
	release()
}
