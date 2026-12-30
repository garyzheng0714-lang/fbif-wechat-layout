package main

import (
	"context"
	"net/http"
	"testing"
)

type hubValidatorProbe struct {
	tag   string
	calls int
}

func (p *hubValidatorProbe) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.Body != nil {
		defer req.Body.Close()
	}
	p.calls++
	p.tag = req.Header.Get("If-None-Match")
	return &http.Response{StatusCode: http.StatusNotModified, Header: make(http.Header), Body: http.NoBody, Request: req}, nil
}

func TestHubSecretsDenialDiscardsOnlyOwnValidator(t *testing.T) {
	const tag = `"unchanged"`
	seeded := func() (*hubSecretsClient, *hubValidatorProbe) {
		c := newHubSecretsClient("https://hub.invalid", "unit")
		probe := &hubValidatorProbe{}
		c.feed.http = &http.Client{Transport: probe}
		c.feed.setETag(tag)
		// 完成首次同步，下一轮才会使用条件请求。
		c.feed.round(context.Background(), func(context.Context) hubOutcome { return hubAnswered })
		c.cred = &mimoCredential{}
		c.version = "seed"
		c.adopted["seed"] = true
		return c, probe
	}
	for _, tc := range []struct {
		status  int
		discard bool
	}{
		{http.StatusUnauthorized, true},
		{http.StatusForbidden, true},
		{http.StatusNotFound, false},
		{http.StatusServiceUnavailable, false},
	} {
		t.Run(http.StatusText(tc.status), func(t *testing.T) {
			c, probe := seeded()
			other, control := seeded()
			c.apply(tc.status, nil)
			if (c.cred == nil) != tc.discard || (c.version == "") != tc.discard || !c.adopted["seed"] {
				t.Fatalf("unexpected local state after %d", tc.status)
			}
			// 只探测下一次请求头。响应由内存传输截断，不需要有效的凭据包。
			c.poll(context.Background())
			other.poll(context.Background())
			if control.calls != 1 || control.tag != tag || other.cred == nil || other.version != "seed" {
				t.Fatal("independent feed lost its cached copy or validator")
			}
			want := tag
			if tc.discard {
				want = ""
			}
			if probe.calls != 1 || probe.tag != want {
				t.Errorf("after %d: requests=%d If-None-Match=%q, want %q", tc.status, probe.calls, probe.tag, want)
			}
		})
	}
}
