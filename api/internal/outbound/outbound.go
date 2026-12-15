// Package outbound 对外发请求的安全边界：只连公网地址、每跳重定向重查、回包限大小，
// 以及 Standard Webhooks 签名的 POST。
package outbound

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"
)

var (
	errUnsafeOutboundTarget = errors.New("unsafe outbound target")
	// ErrResponseTooLarge 回包超过 ReadBounded 给的上限。
	ErrResponseTooLarge = errors.New("outbound response too large")
)

// URLPolicy 判断一个地址能不能连，每一跳重定向都要再判一次。
type URLPolicy func(*url.URL) error

type outboundIPResolver interface {
	LookupNetIP(context.Context, string, string) ([]netip.Addr, error)
}

type outboundDialer interface {
	DialContext(context.Context, string, string) (net.Conn, error)
}

const maxOutboundRedirects = 3

// MaxPageBytes 一个网页或一份接口回包最多读多少（文章抓取、「更多文章」元数据、FoodTalks、渲染服务共用）。
// 公众号文章页光内联脚本就约 4.8 MB（2026-10-10 实测），正文稍长整页就过 5 MB
// （hAjWhCtac9CLCgpeLx84-g 冰雪时光对话稿 5.9 MB）。
const MaxPageBytes = 16 << 20

var blockedOutboundPrefixes = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("10.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("127.0.0.0/8"),
	netip.MustParsePrefix("169.254.0.0/16"),
	netip.MustParsePrefix("172.16.0.0/12"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.168.0.0/16"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("224.0.0.0/4"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("64:ff9b:1::/48"),
	netip.MustParsePrefix("100::/64"),
	netip.MustParsePrefix("2001:2::/48"),
	netip.MustParsePrefix("2001:10::/28"),
	netip.MustParsePrefix("2001:20::/28"),
	netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("fc00::/7"),
	netip.MustParsePrefix("fe80::/10"),
	netip.MustParsePrefix("ff00::/8"),
}

// ParsePublicWebURL 解析并核验公网 http(s) 地址，不安全的报错。
func ParsePublicWebURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return nil, fmt.Errorf("%w: invalid URL", errUnsafeOutboundTarget)
	}
	if err := PublicWebURLPolicy(u); err != nil {
		return nil, err
	}
	return u, nil
}

// PublicMediaURL 规范化后的公网 http(s) 地址；解析不了或不安全返回空串。
func PublicMediaURL(raw string) string {
	u, err := ParsePublicWebURL(raw)
	if err != nil {
		return ""
	}
	return u.String()
}

// PublicWebURLPolicy 只放行 http(s) 公网主机，内网、回环、保留地址一律拒。
func PublicWebURLPolicy(u *url.URL) error {
	if u == nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.Opaque != "" {
		return fmt.Errorf("%w: only absolute HTTP(S) URLs are allowed", errUnsafeOutboundTarget)
	}
	if u.User != nil {
		return fmt.Errorf("%w: URL credentials are not allowed", errUnsafeOutboundTarget)
	}
	if port := u.Port(); port != "" && port != "80" && port != "443" {
		return fmt.Errorf("%w: port is not allowed", errUnsafeOutboundTarget)
	}

	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if isBlockedOutboundHostname(host) {
		return fmt.Errorf("%w: hostname is not public", errUnsafeOutboundTarget)
	}
	if addr, err := netip.ParseAddr(host); err == nil && !isPublicOutboundAddr(addr) {
		return fmt.Errorf("%w: IP address is not public", errUnsafeOutboundTarget)
	}
	return nil
}

func isBlockedOutboundHostname(host string) bool {
	if host == "localhost" || host == "instance-data" || host == "metadata.google.internal" {
		return true
	}
	for _, suffix := range []string{".localhost", ".local", ".internal", ".home.arpa"} {
		if strings.HasSuffix(host, suffix) {
			return true
		}
	}
	return false
}

func isPublicOutboundAddr(addr netip.Addr) bool {
	if !addr.IsValid() {
		return false
	}
	addr = addr.Unmap()
	if !addr.IsGlobalUnicast() || addr.IsPrivate() || addr.IsLoopback() || addr.IsUnspecified() || addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() || addr.IsMulticast() {
		return false
	}
	for _, prefix := range blockedOutboundPrefixes {
		if prefix.Contains(addr) {
			return false
		}
	}
	return true
}

// hostAllowlistCDN 图片代理只放行公众号图床，不能被当成开放代理。
var hostAllowlistCDN = []string{
	"mmbiz.qpic.cn",
	"mmecoa.qpic.cn",
	"mmbiz.qlogo.cn",
	"wx.qlogo.cn",
	"mp.weixin.qq.com",
}

// ImageProxyURLPolicy 在公网规则之上只放行公众号图床。
func ImageProxyURLPolicy(u *url.URL) error {
	if err := PublicWebURLPolicy(u); err != nil {
		return err
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	for _, allowed := range hostAllowlistCDN {
		if host == allowed || strings.HasSuffix(host, "."+allowed) {
			return nil
		}
	}
	return fmt.Errorf("%w: image host is not allowlisted", errUnsafeOutboundTarget)
}

func safeDialContext(resolver outboundIPResolver, dialer outboundDialer) func(context.Context, string, string) (net.Conn, error) {
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, fmt.Errorf("split outbound address: %w", err)
		}

		var addrs []netip.Addr
		if literal, parseErr := netip.ParseAddr(strings.Trim(host, "[]")); parseErr == nil {
			addrs = []netip.Addr{literal}
		} else {
			addrs, err = resolver.LookupNetIP(ctx, "ip", host)
			if err != nil {
				return nil, fmt.Errorf("resolve outbound host: %w", err)
			}
		}
		if len(addrs) == 0 {
			return nil, fmt.Errorf("resolve outbound host: no addresses")
		}
		for _, addr := range addrs {
			if !isPublicOutboundAddr(addr) {
				return nil, fmt.Errorf("%w: DNS returned a non-public address", errUnsafeOutboundTarget)
			}
		}

		var lastErr error
		for _, addr := range addrs {
			conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(addr.String(), port))
			if dialErr == nil {
				return conn, nil
			}
			lastErr = dialErr
		}
		return nil, fmt.Errorf("dial outbound host: %w", lastErr)
	}
}

func outboundRedirectPolicy(policy URLPolicy) func(*http.Request, []*http.Request) error {
	return func(req *http.Request, via []*http.Request) error {
		if len(via) >= maxOutboundRedirects {
			return errors.New("too many redirects")
		}
		if err := policy(req.URL); err != nil {
			return fmt.Errorf("redirect rejected: %w", err)
		}
		return nil
	}
}

// NewClient 连接时再查一次 IP 的 HTTP 客户端，不走进程代理，重定向按 policy 逐跳核验。
func NewClient(timeout time.Duration, policy URLPolicy) *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	// A process-wide HTTP proxy would resolve the attacker-controlled target
	// outside this transport and bypass the connect-time IP check.
	transport.Proxy = nil
	transport.DialContext = safeDialContext(net.DefaultResolver, &net.Dialer{
		Timeout:   8 * time.Second,
		KeepAlive: 30 * time.Second,
	})
	transport.ResponseHeaderTimeout = 10 * time.Second
	transport.TLSHandshakeTimeout = 8 * time.Second

	return &http.Client{
		Timeout:       timeout,
		Transport:     transport,
		CheckRedirect: outboundRedirectPolicy(policy),
	}
}

// Do 先按 policy 核验请求地址再发。
func Do(client *http.Client, req *http.Request, policy URLPolicy) (*http.Response, error) {
	if err := policy(req.URL); err != nil {
		return nil, err
	}
	return client.Do(req)
}

// ReadBounded 最多读 maxBytes，超了返回 ErrResponseTooLarge。
func ReadBounded(r io.Reader, maxBytes int64) ([]byte, error) {
	limited := &io.LimitedReader{R: r, N: maxBytes + 1}
	body, err := io.ReadAll(limited)
	if err != nil {
		return nil, err
	}
	if int64(len(body)) > maxBytes {
		return nil, ErrResponseTooLarge
	}
	return body, nil
}
