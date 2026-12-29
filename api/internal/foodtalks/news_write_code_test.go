package foodtalks

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
)

type newsCodeResponse struct {
	method string
	body   string
}

func (r newsCodeResponse) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.Body != nil {
		defer req.Body.Close()
	}
	if req.Method != r.method || req.URL.Path != NewsPath {
		return nil, errors.New("unexpected news request")
	}
	return &http.Response{
		StatusCode: http.StatusOK,
		Header:     http.Header{"Content-Type": {"application/json"}},
		Body:       io.NopCloser(strings.NewReader(r.body)),
		Request:    req,
	}, nil
}

func TestNewsWritesRequireExplicitSuccessCode(t *testing.T) {
	for _, tc := range []struct {
		name, method, body string
		want               string
	}{
		{"put_empty", http.MethodPut, `{}`, "unknown"},
		{"put_null", http.MethodPut, `null`, "unknown"},
		{"put_missing_code_with_id", http.MethodPut, `{"data":27}`, "unknown"},
		{"put_null_code", http.MethodPut, `{"code":null,"data":null}`, "unknown"},
		{"post_missing_code_with_id", http.MethodPost, `{"msg":"ok","data":27}`, "unknown"},
		{"post_null_code_with_id", http.MethodPost, `{"code":null,"data":27}`, "unknown"},
		{"put_zero", http.MethodPut, `{"code":0,"data":null}`, "success"},
		{"post_zero", http.MethodPost, `{"code":0,"data":27}`, "success"},
		{"post_no_id", http.MethodPost, `{"code":0,"data":null}`, "unknown"},
		{"post_zero_id", http.MethodPost, `{"code":0,"data":0}`, "unknown"},
		{"post_negative_id", http.MethodPost, `{"code":0,"data":-1}`, "unknown"},
		{"put_rejected", http.MethodPut, `{"code":9,"msg":"拒绝"}`, "rejected"},
		{"post_wrong_type", http.MethodPost, `{"code":"0","data":27}`, "unknown"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, err := New("https://unit.invalid", "unit", "", nil)
			if err != nil {
				t.Fatal(err)
			}
			c.HTTPClient.Transport = newsCodeResponse{method: tc.method, body: tc.body}
			n := NewsDefaults("合成测试稿")
			var id int64
			if tc.method == http.MethodPut {
				n.ID = 27
				err = c.UpdateNews(context.Background(), n)
			} else {
				id, err = c.CreateNews(context.Background(), n)
			}
			var apiErr *APIError
			switch tc.want {
			case "success":
				if err != nil || (tc.method == http.MethodPost && id != 27) {
					t.Fatalf("id=%d err=%v", id, err)
				}
			case "rejected":
				if !errors.As(err, &apiErr) || apiErr.Code != 9 || apiErr.Msg != "拒绝" {
					t.Fatalf("expected business error, got %v", err)
				}
			case "unknown":
				if err == nil || errors.As(err, &apiErr) || id != 0 {
					t.Fatalf("expected unconfirmed write, got id=%d err=%v", id, err)
				}
			}
		})
	}
}
