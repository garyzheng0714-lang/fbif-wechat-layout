package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
)

// fakeContribVideoWorld 投稿系统的审稿地址、上传服务的预签名、图床的直传和公开地址，全接到本机假服务上。
type fakeContribVideoWorld struct {
	mu        sync.Mutex
	review    map[string][]byte // 审稿地址路径 → 视频
	stored    map[string][]byte // 图床里的文件
	readback  func([]byte) []byte
	puts      int
	presigned []map[string]string
}

func newFakeContribVideoWorld(t *testing.T) (*fakeContribVideoWorld, contribVideoMirror) {
	t.Helper()
	w := &fakeContribVideoWorld{review: map[string][]byte{}, stored: map[string][]byte{}, readback: func(b []byte) []byte { return b }}
	media := httptest.NewTLSServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		w.mu.Lock()
		defer w.mu.Unlock()
		switch {
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/files/review/"):
			data, ok := w.review[r.URL.Path]
			if !ok {
				http.NotFound(rw, r)
				return
			}
			_, _ = rw.Write(data)
		case r.Method == http.MethodPut && r.URL.Path == "/put" && r.URL.Query().Get("sig") == "ok":
			if r.Header.Get("Content-Type") != "video/mp4" || r.ContentLength <= 0 {
				http.Error(rw, "SignatureDoesNotMatch", http.StatusForbidden)
				return
			}
			body, _ := io.ReadAll(r.Body)
			w.stored[r.URL.Query().Get("key")] = body
			w.puts++
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/wechat-layout/"):
			data, ok := w.stored[strings.TrimPrefix(r.URL.Path, "/wechat-layout/")]
			if !ok {
				http.NotFound(rw, r)
				return
			}
			_, _ = rw.Write(w.readback(data))
		default:
			http.Error(rw, "unexpected", http.StatusTeapot)
		}
	}))
	t.Cleanup(media.Close)
	upload := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/oss-presign" || r.Header.Get("Origin") == "" {
			http.Error(rw, `{"error":"forbidden"}`, http.StatusForbidden)
			return
		}
		var req struct {
			Items []map[string]string `json:"items"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		w.mu.Lock()
		w.presigned = append(w.presigned, req.Items...)
		w.mu.Unlock()
		key := req.Items[0]["key"]
		_ = json.NewEncoder(rw).Encode(map[string]any{"results": []map[string]string{{
			"put_url":    "https://bucket.oss-cn-hangzhou.aliyuncs.com/put?sig=ok&key=" + url.QueryEscape(key),
			"public_url": "https://bucket.oss-cn-hangzhou.aliyuncs.com/wechat-layout/" + key,
		}}})
	}))
	t.Cleanup(upload.Close)
	t.Setenv("WECHAT_UPLOAD_ENDPOINT", upload.URL+"/api/wechat-upload") // 和线上一样配的是老入口，按路径换成预签名

	target, _ := url.Parse(media.URL)
	base := media.Client().Transport
	client := &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			r = r.Clone(r.Context())
			r.URL.Host = target.Host
			return base.RoundTrip(r)
		}),
		CheckRedirect: contribVideoClient.CheckRedirect,
	}
	return w, contribVideoMirror{client: client}
}

func contribTestVideo(w *fakeContribVideoWorld, data []byte) contribVideo {
	w.review["/files/review/d_v/1/vid_a"] = data
	return contribVideo{URL: "https://mp.foodtalks.cn/files/review/d_v/1/vid_a?sig=x", SHA256: sha256Hex(data), Size: int64(len(data)), Width: 1280, Height: 720}
}

// TestContribVideoMirror 视频转存：取审稿地址、对大小和指纹、要预签名直传地址、PUT 上图床、从公开地址读回再对，对上才给地址。
func TestContribVideoMirror(t *testing.T) {
	w, m := newFakeContribVideoWorld(t)
	v := contribTestVideo(w, contribMP4)
	got, err := m.mirror(context.Background(), "contrib-d_v-vid_a", v)
	if err != nil {
		t.Fatal(err)
	}
	if got != "https://bucket.oss-cn-hangzhou.aliyuncs.com/wechat-layout/contrib-d_v-vid_a.mp4" || !bytes.Equal(w.stored["contrib-d_v-vid_a.mp4"], contribMP4) {
		t.Fatalf("转存地址 %s，图床里 %d 字节", got, len(w.stored["contrib-d_v-vid_a.mp4"]))
	}
	if len(w.presigned) != 1 || w.presigned[0]["content_type"] != "video/mp4" {
		t.Fatalf("预签名要带视频类型：%v", w.presigned)
	}
}

// 指纹或大小对不上、读回来不是同一段、不是视频，都停下要人看，不换地址；取回来就不对的不往图床传。
func TestContribVideoMirrorStopsOnMismatch(t *testing.T) {
	cases := map[string]func(w *fakeContribVideoWorld, v *contribVideo){
		"指纹不对": func(_ *fakeContribVideoWorld, v *contribVideo) { v.SHA256 = strings.Repeat("0", 64) },
		"大小不对": func(_ *fakeContribVideoWorld, v *contribVideo) { v.Size++ },
		"读回不是同一段": func(w *fakeContribVideoWorld, _ *contribVideo) {
			w.readback = func(b []byte) []byte { return append(append([]byte(nil), b...), 'x') }
		},
		"不是视频": func(w *fakeContribVideoWorld, v *contribVideo) {
			*v = contribTestVideo(w, []byte("<html>not a video</html>"))
		},
	}
	for name, mut := range cases {
		w, m := newFakeContribVideoWorld(t)
		v := contribTestVideo(w, contribMP4)
		mut(w, &v)
		_, err := m.mirror(context.Background(), "contrib-d_v-vid_a", v)
		if !errors.Is(err, errContribNeedsPerson) {
			t.Errorf("%s：要停下要人看，结果 %v", name, err)
		}
		if name != "读回不是同一段" && w.puts != 0 {
			t.Errorf("%s：取回来就不对，不该往图床传", name)
		}
	}
}

// 正文里的视频、视频封面占位都要换成这次的地址；缺一个就报错，不留占位地址出去。
func TestContribMediaURLsReplaceVideoAndPoster(t *testing.T) {
	html := `<p><video src="` + contribVideoPlaceholder + `vid_a" poster="` + contribImagePlaceholder + `img_p"></video></p>`
	got, err := withContribMediaURLs(html, contribMediaURLs{
		images: map[string]string{"img_p": "https://oss.example.com/p.jpg?a=1&b=2"},
		videos: map[string]string{"vid_a": "https://oss.example.com/v.mp4"},
	})
	if err != nil || got != `<p><video src="https://oss.example.com/v.mp4" poster="https://oss.example.com/p.jpg?a=1&amp;b=2"></video></p>` {
		t.Fatalf("%s %v", got, err)
	}
	if _, err := withContribMediaURLs(html, contribMediaURLs{images: map[string]string{"img_p": "https://x/p.jpg"}}); err == nil || !strings.Contains(err.Error(), "vid_a") {
		t.Fatalf("缺视频地址要报错：%v", err)
	}
}

// 列表项、四级标题、视频接图注、合并格子交给排版时原样带上；有序只认 li 上的 true。
func TestContribLayoutBlocksCarryNewKinds(t *testing.T) {
	c, err := parseContribContent(loadContribVector(t).Content, contribRefStored)
	if err != nil {
		t.Fatal(err)
	}
	var kinds []string
	var ordered []bool
	var spans [][2]int
	for _, b := range c.layoutBlocks(contribRefStored) {
		kinds = append(kinds, b.K)
		if b.K == "li" {
			ordered = append(ordered, b.Ordered)
		}
		if b.K == "h" && b.Level == 4 && b.Text != "（1）三级 <小标题>" {
			t.Fatalf("四级标题 %+v", b)
		}
		if b.K == "video" && (b.Src != contribVideoPlaceholder+"vid_clip01" || b.Poster != contribImagePlaceholder+"img_poster01") {
			t.Fatalf("视频 %+v", b)
		}
		for _, row := range b.Rows {
			for _, cell := range row {
				if cell.Colspan > 0 || cell.Rowspan > 0 {
					spans = append(spans, [2]int{cell.Colspan, cell.Rowspan})
				}
			}
		}
	}
	if got := strings.Join(kinds, ","); !strings.Contains(got, "li,li,li,li,li,video,cap,table") {
		t.Fatalf("块的顺序 %s", got)
	}
	if want := []bool{false, false, true, true, false}; !equalBools(ordered, want) {
		t.Fatalf("有序 %v，应为 %v", ordered, want)
	}
	if len(spans) != 3 || spans[0] != [2]int{2, 0} || spans[1] != [2]int{0, 2} || spans[2] != [2]int{3, 2} {
		t.Fatalf("合并格子 %v（colspan:1 要规范掉）", spans)
	}
	if !strings.Contains(c.plainText(), "有序二项链接") {
		t.Fatal("列表项的字要进送审全文")
	}
}

func equalBools(a, b []bool) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
