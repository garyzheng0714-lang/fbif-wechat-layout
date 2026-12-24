package foodtalks

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

func encodeSamplePNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	img.Set(0, 0, color.RGBA{R: 12, G: 34, B: 56, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func encodeSampleJPEG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 80}); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func encodeSampleGIF(t *testing.T) []byte {
	t.Helper()
	img := image.NewPaletted(image.Rect(0, 0, 2, 2), color.Palette{color.Black, color.White})
	var buf bytes.Buffer
	if err := gif.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

var sampleWebPBytes = []byte("RIFF\x10\x00\x00\x00WEBPVP8 ")

func TestAliyunSignAndUploadMultipartOrderAndNoAuthForwarding(t *testing.T) {
	const (
		probeToken = "secret-site-token-99887766"
		probeSig   = "secret-oss-signature-11223344"
		probePol   = "eyJleHBpcmF0aW9uIjoiMjAyNi0xMi0zMVQwMDowMDowMFoifQ=="
		probeAK    = "LTAI5tSecretAccessKeyId"
	)

	var signAuth string
	signSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != AliyunSignPath {
			t.Errorf("unexpected sign request: %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
			return
		}
		signAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"code":0,"msg":"success","data":{"uploadHost":"%s","fileHost":"%s","signature":"%s","policy":"%s","accessKeyId":"%s"}}`,
			DefaultUploadHost, DefaultFileHost, probeSig, probePol, probeAK)
	}))
	defer signSrv.Close()

	cli, err := New(signSrv.URL, probeToken, "", nil)
	if err != nil {
		t.Fatal(err)
	}

	var (
		gotHost     string
		gotHeaders  http.Header
		fieldOrder  []string
		fieldValues = map[string]string{}
		fileCT      string
		fileName    string
		fileData    []byte
	)
	cli.UploadClient = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			gotHost = r.URL.String()
			gotHeaders = r.Header.Clone()
			mediaType, params, parseErr := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if parseErr != nil || mediaType != "multipart/form-data" {
				t.Errorf("expected multipart/form-data, got %q err=%v", r.Header.Get("Content-Type"), parseErr)
			}
			mr := multipart.NewReader(r.Body, params["boundary"])
			for {
				p, nextErr := mr.NextPart()
				if nextErr == io.EOF {
					break
				}
				if nextErr != nil {
					t.Fatalf("read multipart part: %v", nextErr)
				}
				name := p.FormName()
				fieldOrder = append(fieldOrder, name)
				b, _ := io.ReadAll(p)
				if name == "file" {
					fileCT = p.Header.Get("Content-Type")
					fileName = p.FileName()
					fileData = b
				} else {
					fieldValues[name] = string(b)
				}
			}
			return &http.Response{
				StatusCode: http.StatusOK,
				Body:       io.NopCloser(strings.NewReader("")),
				Header:     make(http.Header),
			}, nil
		}),
	}

	sign, err := cli.GetAliyunUploadSign(context.Background())
	if err != nil {
		t.Fatalf("GetAliyunUploadSign: %v", err)
	}
	if signAuth != "Bearer "+probeToken {
		t.Fatalf("sign endpoint must carry site auth header, got %q", signAuth)
	}
	if diag := fmt.Sprintf("%v %+v %#v", sign, sign, sign); strings.Contains(diag, probeSig) || strings.Contains(diag, probePol) || strings.Contains(diag, probeAK) {
		t.Fatalf("AliyunUploadSign diagnostics leaked secrets: %s", diag)
	}

	pngBytes := encodeSamplePNG(t)
	uploadedURL, err := cli.UploadNewsImage(context.Background(), sign, pngBytes)
	if err != nil {
		t.Fatalf("UploadNewsImage: %v", err)
	}

	if gotHost != DefaultUploadHost {
		t.Fatalf("upload target = %q, want %q", gotHost, DefaultUploadHost)
	}
	for _, forbidden := range []string{"Authorization", "Origin", "Referer", "Cookie"} {
		if v := gotHeaders.Get(forbidden); v != "" {
			t.Fatalf("must not forward %s header to uploadHost, got %q", forbidden, v)
		}
	}
	wantOrder := []string{"key", "signature", "policy", "OSSAccessKeyId", "success_action_status", "file"}
	if strings.Join(fieldOrder, ",") != strings.Join(wantOrder, ",") {
		t.Fatalf("multipart field order = %v, want %v (file must be last)", fieldOrder, wantOrder)
	}
	if fieldValues["signature"] != probeSig || fieldValues["policy"] != probePol || fieldValues["OSSAccessKeyId"] != probeAK || fieldValues["success_action_status"] != "200" {
		t.Fatalf("unexpected form fields: %+v", fieldValues)
	}
	if !strings.HasPrefix(fieldValues["key"], "image/news/") || !strings.HasSuffix(fieldValues["key"], ".png") {
		t.Fatalf("unexpected object key: %q", fieldValues["key"])
	}
	if fileCT != "image/png" || !strings.HasSuffix(fileName, ".png") || !bytes.Equal(fileData, pngBytes) {
		t.Fatalf("unexpected file part: ct=%q name=%q len=%d", fileCT, fileName, len(fileData))
	}
	wantURL := DefaultFileHost + "/" + fieldValues["key"]
	if uploadedURL != wantURL {
		t.Fatalf("uploaded URL = %q, want %q", uploadedURL, wantURL)
	}
}

func TestGetAliyunUploadSignRedactsErrorsAndPreservesAuthClassification(t *testing.T) {
	const (
		probeToken = "secret-site-token-abcdef1234"
		probeSig   = "fake-signature-99887766"
		probePol   = "fake-policy-eyJleHAiOjF9"
		probeAK    = "LTAI5tFakeAccessKeyId999"
	)

	cases := []struct {
		name         string
		status       int
		body         string
		wantSentinel error
	}{
		{
			name:   "503 回显签名与秘钥不得外泄",
			status: http.StatusServiceUnavailable,
			body:   `{"code":503,"msg":"upstream down","signature":"` + probeSig + `","policy":"` + probePol + `","accessKeyId":"` + probeAK + `","token":"` + probeToken + `"}`,
		},
		{
			name:   "500 原始响应片段不得外泄",
			status: http.StatusInternalServerError,
			body:   `<html>debug signature=` + probeSig + ` policy=` + probePol + ` accessKeyId=` + probeAK + `</html>`,
		},
		{
			name:         "401 保留凭证失效分类且不泄露",
			status:       http.StatusUnauthorized,
			body:         `{"code":401,"msg":"error","data":"` + probeToken + `","signature":"` + probeSig + `"}`,
			wantSentinel: ErrUnauthorized,
		},
		{
			name:         "JSON 403 保留凭证失效分类且不泄露",
			status:       http.StatusForbidden,
			body:         `{"code":403,"msg":"forbidden","accessKeyId":"` + probeAK + `"}`,
			wantSentinel: ErrUnauthorized,
		},
		{
			name:         "HTML 403 保留网关拦截分类且不回显响应",
			status:       http.StatusForbidden,
			body:         `<html>waf blocked policy=` + probePol + `</html>`,
			wantSentinel: ErrGatewayBlocked,
		},
		{
			name:   "200 业务失败不回显秘钥与原始 msg",
			status: http.StatusOK,
			body:   `{"code":500,"msg":"bad sign ` + probeSig + ` ` + probePol + ` ` + probeAK + `","data":null}`,
		},
		{
			name:   "200 非 JSON 不回显原文",
			status: http.StatusOK,
			body:   `plain-text-error signature=` + probeSig + ` policy=` + probePol + ` accessKeyId=` + probeAK,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer srv.Close()

			cli, err := New(srv.URL, probeToken, "", nil)
			if err != nil {
				t.Fatal(err)
			}
			_, err = cli.GetAliyunUploadSign(context.Background())
			if err == nil {
				t.Fatal("expected error")
			}
			if tc.wantSentinel != nil && !errors.Is(err, tc.wantSentinel) {
				t.Fatalf("got err=%v, want errors.Is(_, %v)", err, tc.wantSentinel)
			}
			msg := err.Error()
			for _, secret := range []string{probeToken, probeSig, probePol, probeAK, "upstream down", "waf blocked", "plain-text-error"} {
				if strings.Contains(msg, secret) {
					t.Fatalf("sign error leaked %q: %s", secret, msg)
				}
			}
		})
	}
}

func TestIsTargetMediaURLRecognizesFileHostAndUploadHost(t *testing.T) {
	allowed := []string{
		"https://static.foodtalks.cn/image/news/demo.png",
		"https://fb-prod.oss-cn-shanghai.aliyuncs.com/image/news/demo.jpg",
		"https://fb-prod.oss-cn-shanghai.aliyuncs.com/image/post/abc.webp",
	}
	for _, u := range allowed {
		if !IsTargetMediaURL(u, DefaultFileHost, DefaultUploadHost) {
			t.Fatalf("expected target media URL to be accepted: %s", u)
		}
	}
	rejected := []string{
		"http://static.foodtalks.cn/image/news/demo.png",
		"http://fb-prod.oss-cn-shanghai.aliyuncs.com/image/news/demo.jpg",
		"https://static.foodtalks.cn",
		"https://static.foodtalks.cn/",
		"https://fb-prod.oss-cn-shanghai.aliyuncs.com/",
		"https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/a.jpg",
		"https://evil.example.com/image/news/a.jpg",
		"https://user:pass@static.foodtalks.cn/image/news/a.jpg",
	}
	for _, u := range rejected {
		if IsTargetMediaURL(u, DefaultFileHost, DefaultUploadHost) {
			t.Fatalf("expected non-target or invalid URL to be rejected: %s", u)
		}
	}
}

func TestAliyunUploadSignExpiryParsingAndNeedsRefresh(t *testing.T) {
	base := time.Date(2026, 12, 24, 6, 45, 0, 0, time.UTC)
	exp30 := base.Add(30 * time.Second)
	exp25 := base.Add(25 * time.Second)
	policy25 := base64.StdEncoding.EncodeToString([]byte(`{"expiration":"` + exp25.Format(time.RFC3339) + `"}`))

	// 同时有 expire（+30s）与 policy expiration（+25s）时取更早者
	sign, err := normalizeAndValidateSign(AliyunUploadSign{
		UploadHost:  DefaultUploadHost,
		FileHost:    DefaultFileHost,
		Signature:   "sig",
		Policy:      policy25,
		AccessKeyID: "ak",
		Expire:      strconv.FormatInt(exp30.Unix(), 10),
	})
	if err != nil {
		t.Fatal(err)
	}
	if !sign.ExpiresAt.Equal(exp25) {
		t.Fatalf("ExpiresAt = %v, want earlier policy expiry %v", sign.ExpiresAt, exp25)
	}
	if sign.NeedsRefresh(base.Add(10*time.Second), 8*time.Second) {
		t.Fatal("剩余 15s 不应触发刷新")
	}
	if !sign.NeedsRefresh(base.Add(17*time.Second), 8*time.Second) {
		t.Fatal("剩余 8s 达到余量阈值应触发刷新")
	}

	// 仅提供 10 位 Unix 秒 expire 字符串（无 JSON policy）
	onlyExpire, err := normalizeAndValidateSign(AliyunUploadSign{
		UploadHost:  DefaultUploadHost,
		FileHost:    DefaultFileHost,
		Signature:   "sig",
		Policy:      "opaque-policy",
		AccessKeyID: "ak",
		Expire:      strconv.FormatInt(exp30.Unix(), 10),
	})
	if err != nil {
		t.Fatal(err)
	}
	if !onlyExpire.ExpiresAt.Equal(exp30) {
		t.Fatalf("onlyExpire ExpiresAt = %v, want %v", onlyExpire.ExpiresAt, exp30)
	}

	// 未提供过期字段的测试签名保持兼容不误判过期
	noExpire, err := normalizeAndValidateSign(AliyunUploadSign{
		UploadHost:  DefaultUploadHost,
		FileHost:    DefaultFileHost,
		Signature:   "sig",
		Policy:      "opaque-policy",
		AccessKeyID: "ak",
	})
	if err != nil {
		t.Fatal(err)
	}
	if noExpire.NeedsRefresh(base.Add(time.Hour), 8*time.Second) {
		t.Fatal("无过期字段的兼容签名不应被判为过期")
	}
}

func TestDetectNewsImageFormat(t *testing.T) {
	cases := []struct {
		name     string
		data     []byte
		wantExt  string
		wantMIME string
		wantErr  bool
	}{
		{"jpg", encodeSampleJPEG(t), "jpg", "image/jpeg", false},
		{"png", encodeSamplePNG(t), "png", "image/png", false},
		{"gif", encodeSampleGIF(t), "gif", "image/gif", false},
		{"webp", sampleWebPBytes, "webp", "image/webp", false},
		{"empty", nil, "", "", true},
		{"html", []byte("<html>403 forbidden</html>"), "", "", true},
		{"svg", []byte(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`), "", "", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ext, mimeType, err := DetectNewsImageFormat(tc.data)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error for %s", tc.name)
				}
				return
			}
			if err != nil || ext != tc.wantExt || mimeType != tc.wantMIME {
				t.Fatalf("got (%q, %q, %v), want (%q, %q, nil)", ext, mimeType, err, tc.wantExt, tc.wantMIME)
			}
		})
	}
}

func TestUploadRejectsUntrustedHostsRedirectsAndNon200WithoutLeakingSecrets(t *testing.T) {
	const (
		probeSig = "sig-secret-value-999"
		probePol = "pol-secret-value-888"
		probeAK  = "ak-secret-value-777"
	)
	cli, err := New("https://api-we.foodtalks.cn", "token-12345678", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	jpgBytes := encodeSampleJPEG(t)

	badHosts := []string{
		"http://fb-prod.oss-cn-shanghai.aliyuncs.com",
		"https://evil.example.com",
		"https://fb-prod.oss-cn-shanghai.aliyuncs.com/extra",
		"https://127.0.0.1",
		"https://user:pass@fb-prod.oss-cn-shanghai.aliyuncs.com",
	}
	for _, host := range badHosts {
		_, err := cli.UploadNewsImage(context.Background(), AliyunUploadSign{
			UploadHost:  host,
			FileHost:    DefaultFileHost,
			Signature:   probeSig,
			Policy:      probePol,
			AccessKeyID: probeAK,
		}, jpgBytes)
		if err == nil {
			t.Fatalf("must reject untrusted uploadHost %q", host)
		}
		if strings.Contains(err.Error(), "evil.example.com") || strings.Contains(err.Error(), probeSig) || strings.Contains(err.Error(), probeAK) {
			t.Fatalf("error leaked host or secret: %v", err)
		}
	}

	// Reject redirect (302)
	cli.UploadClient = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			h := make(http.Header)
			h.Set("Location", "https://evil.example.com/steal")
			return &http.Response{
				StatusCode: http.StatusFound,
				Header:     h,
				Body:       io.NopCloser(strings.NewReader("")),
				Request:    r,
			}, nil
		}),
	}
	validSign := AliyunUploadSign{
		UploadHost:  DefaultUploadHost,
		FileHost:    DefaultFileHost,
		Signature:   probeSig,
		Policy:      probePol,
		AccessKeyID: probeAK,
	}
	if _, err := cli.UploadNewsImage(context.Background(), validSign, jpgBytes); err == nil {
		t.Fatal("must reject redirect on upload POST")
	}

	// Reject non-200 without leaking OSS error XML / secrets
	cli.UploadClient = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusForbidden,
				Header:     make(http.Header),
				Body:       io.NopCloser(strings.NewReader("<Error><AccessKeyId>" + probeAK + "</AccessKeyId><Signature>" + probeSig + "</Signature></Error>")),
			}, nil
		}),
	}
	_, err = cli.UploadNewsImage(context.Background(), validSign, jpgBytes)
	if err == nil {
		t.Fatal("must fail on HTTP 403 from uploadHost")
	}
	if strings.Contains(err.Error(), probeAK) || strings.Contains(err.Error(), probeSig) || strings.Contains(err.Error(), probePol) {
		t.Fatalf("non-200 error leaked secrets: %v", err)
	}
}
