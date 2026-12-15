package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/riskcheck"
)

// 投稿系统 internal/blocks 算出来的样例（testdata/contrib-hash.json），两边规范 JSON 和哈希必须一字不差。
func TestContribHashMatchesSubmissionSystem(t *testing.T) {
	vec := loadContribVector(t)
	c, err := parseContribContent(vec.Content, contribRefStored)
	if err != nil {
		t.Fatal(err)
	}
	if got := string(c.canonical()); got != vec.Canonical {
		t.Fatalf("规范 JSON 和投稿系统的不一样：\n排版工具 %s\n投稿系统 %s", got, vec.Canonical)
	}
	if got := c.hash(); got != vec.Hash {
		t.Fatalf("内容哈希 %s，投稿系统算的是 %s", got, vec.Hash)
	}
	if ids := strings.Join(c.imageIDs(), ","); ids != "img_cover01,img_body01,img_poster01" {
		t.Fatalf("用到的图 %s（视频封面也算图）", ids)
	}
	if ids := strings.Join(c.videoIDs(), ","); ids != "vid_clip01" {
		t.Fatalf("用到的视频 %s", ids)
	}
}

type contribVector struct {
	Content   json.RawMessage `json:"content"`
	Canonical string          `json:"canonical"`
	Hash      string          `json:"hash"`
}

func loadContribVector(t *testing.T) contribVector {
	t.Helper()
	b, err := os.ReadFile("testdata/contrib-hash.json")
	if err != nil {
		t.Fatal(err)
	}
	var v contribVector
	if err := json.Unmarshal(b, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestContribParseRejectsOutsideWhitelist(t *testing.T) {
	base := `{"title":"t","subtype":"other","summary":"","sourceName":"","author":"","coverImageId":"c1","blocks":%s}`
	cases := map[string]string{
		"多一种块":       `[{"k":"audio","src":"contrib-video:v1"}]`,
		"视频引用外站":     `[{"k":"video","src":"https://example.com/a.mp4"}]`,
		"视频封面不是图":    `[{"k":"video","src":"contrib-video:v1","poster":"contrib-video:v2"}]`,
		"图片带封面":      `[{"k":"img","src":"contrib-image:a1","poster":"contrib-image:a2"}]`,
		"段落带有序":      `[{"k":"txt","runs":[{"type":"txt","text":"a"}],"ordered":true}]`,
		"列表项带 text":  `[{"k":"li","text":"a"}]`,
		"五级标题":       `[{"k":"h","text":"a","level":5}]`,
		"多一个字段":      `[{"k":"txt","runs":[{"type":"txt","text":"a"}],"color":"red"}]`,
		"片段带字色":      `[{"k":"txt","runs":[{"type":"txt","text":"a","color":"ff0000"}]}]`,
		"脚本链接":       `[{"k":"txt","runs":[{"type":"link","text":"a","href":"javascript:alert(1)"}]}]`,
		"图注不跟图片":     `[{"k":"cap","text":"a"}]`,
		"图片引用外站":     `[{"k":"img","src":"https://evil.example/a.png"}]`,
		"图片用占位地址交稿":  `[{"k":"img","src":"https://contrib.invalid/img/a1"}]`,
		"段落里塞 html":  `[{"k":"txt","runs":[{"type":"txt","text":"a"}],"text":"<b>x</b>"}]`,
		"普通文字带链接":    `[{"k":"txt","runs":[{"type":"txt","text":"a","href":"https://example.com"}]}]`,
		"内容后面还有一个对象": `[]}{"x":1`,
	}
	row := func(n int) string { return "[" + strings.TrimSuffix(strings.Repeat(`{},`, n), ",") + "]" }
	for name, blocks := range map[string]string{
		"表格没有行":      `[{"k":"table","rows":[]}]`,
		"表格有空行":      `[{"k":"table","rows":[[]]}]`,
		"表格行不齐":      `[{"k":"table","rows":[[{},{}],[{}]]}]`,
		"表格超 1000 行": `[{"k":"table","rows":[` + strings.TrimSuffix(strings.Repeat(row(1)+",", contribTableMaxRows+1), ",") + `]}]`,
		"表格超 20 列":   `[{"k":"table","rows":[` + row(21) + `]}]`,
		"表格多一个字段":    `[{"k":"table","rows":[[{}]],"text":"x"}]`,
		"表格带 runs":   `[{"k":"table","rows":[[{}]],"runs":[{"type":"txt","text":"a"}]}]`,
		"格子多一个字段":    `[{"k":"table","rows":[[{"runs":[{"type":"txt","text":"a"}],"align":"left"}]]}]`,
		"合并格子写 0":    `[{"k":"table","rows":[[{"colspan":0},{}]]}]`,
		"合并格子写小数":    `[{"k":"table","rows":[[{"colspan":1.5},{}]]}]`,
		"合并格子盖到别人":   `[{"k":"table","rows":[[{"rowspan":2},{}],[{"colspan":2}]]}]`,
		"合并格子伸出表外":   `[{"k":"table","rows":[[{"rowspan":3},{}],[{}]]}]`,
		"整行被盖还写了格子":  `[{"k":"table","rows":[[{"colspan":2,"rowspan":2}],[{}]]}]`,
		"开头就是空行":     `[{"k":"table","rows":[[],[{}]]}]`,
		"格子里坏链接":     `[{"k":"table","rows":[[{"runs":[{"type":"link","text":"a","href":"javascript:alert(1)"}]}]]}]`,
		"格子里片段带字色":   `[{"k":"table","rows":[[{"runs":[{"type":"txt","text":"a","color":"ff0000"}]}]]}]`,
		"格子里普通文字带链接": `[{"k":"table","rows":[[{"runs":[{"type":"txt","text":"a","href":"https://example.com"}]}]]}]`,
		"段落带 rows":   `[{"k":"txt","runs":[{"type":"txt","text":"a"}],"rows":[[{}]]}]`,
	} {
		cases[name] = blocks
	}
	for name, blocks := range cases {
		if _, err := parseContribContent(json.RawMessage(fmt.Sprintf(base, blocks)), contribRefStored); !errors.Is(err, errContribContent) {
			t.Errorf("%s：应该拒收，结果 %v", name, err)
		}
	}
	if _, err := parseContribContent(json.RawMessage(fmt.Sprintf(base, `[{"k":"img","src":"https://contrib.invalid/img/a1"},{"k":"cap","text":"图"}]`)), contribRefPlaceholder); err != nil {
		t.Fatalf("排版预览用占位地址应该收：%v", err)
	}
}

// 表格收得下：1000 行、20 列、空格子；header:false 和空 runs 规范掉，格子里的字进全文审核，只有表格也算有正文。
func TestContribParseTable(t *testing.T) {
	cells := strings.TrimSuffix(strings.Repeat(`{"runs":[],"header":false},`, contribTableMaxCols), ",")
	rows := strings.TrimSuffix(strings.Repeat("["+cells+"],", contribTableMaxRows), ",")
	big := `{"title":"t","subtype":"other","summary":"","sourceName":"","author":"","coverImageId":"c1","blocks":[{"k":"table","rows":[` + rows + `]}]}`
	c, err := parseContribContent(json.RawMessage(big), contribRefStored)
	if err != nil {
		t.Fatalf("1000 行 20 列应该收：%v", err)
	}
	if got := string(c.canonical()); strings.Contains(got, "header") || strings.Contains(got, `"runs"`) || !strings.Contains(got, `"rows":[[{},{}`) {
		t.Fatalf("header:false 和空 runs 应该规范掉，留空格子 {}：%.200s", got)
	}

	one := `{"title":"t","subtype":"other","summary":"","sourceName":"","author":"","coverImageId":"c1","blocks":[{"k":"table","rows":[` +
		`[{"runs":[{"type":"txt","text":"品牌"}],"header":true},{"runs":[{"type":"txt","text":"说明"}],"header":true}],` +
		`[{"runs":[{"type":"txt","text":"雀巢","bold":true}]},{"runs":[{"type":"txt","text":"甲"},{"type":"txt","text":"\n"},{"type":"link","text":"官网","href":"https://example.com"}]}],` +
		`[{},{"runs":[{"type":"txt","text":"只有右边"}]}]]}]}`
	c, err = parseContribContent(json.RawMessage(one), contribRefStored)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := c.plainText(), "品牌 | 说明\n雀巢 | 甲 官网\n | 只有右边"; got != want {
		t.Fatalf("送审全文 %q，应为 %q", got, want)
	}
	if m := c.missing(); m != "" {
		t.Fatalf("只有表格也算有正文：%s", m)
	}
}

// 交给渲染服务的整份请求存成样例（testdata/contrib-render-request.json），tests/render-service-site.test.mjs 拿它真排一遍网站表格。
// 请求一变就失败，看过确认后 GOLDEN_UPDATE=1 go test -run TestContribRenderRequestSample 重写。
func TestContribRenderRequestSample(t *testing.T) {
	c, err := parseContribContent(loadContribVector(t).Content, contribRefStored)
	if err != nil {
		t.Fatal(err)
	}
	req := contribRenderRequest(c, contribMember{Company: c.SourceName}, contribRefStored)
	got, err := json.MarshalIndent(req, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	got = append(got, '\n')
	var table *Block
	for i, b := range req["blocks"].([]Block) {
		if b.K == "table" {
			table = &req["blocks"].([]Block)[i]
			break
		}
	}
	if table == nil || len(table.Rows) != 2 || !table.Rows[0][0].Header || table.Rows[1][0].Header ||
		!table.Rows[1][1].Runs[0].Bold || table.Rows[1][1].Runs[1].Text != "\n" || table.Rows[1][1].Runs[2].Href != "https://example.com/n?a=1&b=2" ||
		len(table.Rows[1][2].Runs) != 0 {
		t.Fatalf("表格交给排版时表头、加粗、换行、链接、空格子要原样带上：%+v", table)
	}
	const path = "testdata/contrib-render-request.json"
	if os.Getenv("GOLDEN_UPDATE") != "" {
		if err := os.WriteFile(path, got, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("没有 %s：GOLDEN_UPDATE=1 go test -run TestContribRenderRequestSample 生成后看过再提交", path)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("交给渲染服务的请求变了，看过确认后 GOLDEN_UPDATE=1 重写：\n%s", got)
	}
}

// 审稿图地址：每条线只认自己那个投稿站的，测试站的图进不了正式线，正式站的图进不了测试线。
func TestContribReviewImageURLAllowed(t *testing.T) {
	for raw, want := range map[string][2]bool{ // 测试线、正式线
		"https://mp.foodtalks.cn/test/files/review/d1/1/img_a?sig=ab": {true, false},
		"https://mp.foodtalks.cn/files/review/d1/1/img_a?sig=ab":      {false, true},
		"http://mp.foodtalks.cn/test/files/review/d1/1/img_a":         {false, false},
		"http://mp.foodtalks.cn/files/review/d1/1/img_a":              {false, false},
		"https://evil.example/test/files/review/d1/1/img_a":           {false, false},
		"https://evil.example/files/review/d1/1/img_a":                {false, false},
		"https://mp.foodtalks.cn/test/files/review/../../etc":         {false, false},
		"https://mp.foodtalks.cn/files/review/../../etc":              {false, false},
		"https://user@mp.foodtalks.cn/files/review/d1/1/img_a":        {false, false},
		"https://mp.foodtalks.cn/test/files/review/":                  {false, false},
		"https://mp.foodtalks.cn/files/review/":                       {false, false},
	} {
		for i, line := range []contribLine{contribLineTest, contribLineProd} {
			if got := line.reviewImageURLAllowed(raw); got != want[i] {
				t.Errorf("%s 线 %s：%v，应为 %v", line.name, raw, got, want[i])
			}
		}
	}
}

// ---------- 流水线 ----------

type fakeContribSite struct {
	mu     sync.Mutex
	news   map[int64]foodTalksNewsDetail
	writes []foodTalksNews
	nextID int64

	// 客户快讯：编号和资讯各数各的（真站是两张表），同号的资讯和快讯都从 1 起。
	flashes      []foodTalksFlash
	flashCreates []foodTalksNewFlash // 每一次调新建都记，没建成的也记
	// flashFault 下一次新建出什么事：lost 没建成也没回音，created 建成了但没回音，rejected 后台明确拒了。
	flashFault    string
	flashGetFails int  // 接下来几次读快讯失败
	newsRejected  bool // 下一次建资讯后台回业务错
}

func (s *fakeContribSite) CreateFlash(_ context.Context, f foodTalksNewFlash) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.flashCreates = append(s.flashCreates, f)
	fault := s.flashFault
	s.flashFault = ""
	switch fault {
	case "rejected":
		return 0, &foodTalksAPIError{Code: 500, Msg: "内容不合规"}
	case "lost":
		return 0, errors.New("read tcp: i/o timeout")
	}
	status := 0
	if f.Publish {
		status = 1
	}
	id := int64(len(s.flashes) + 1)
	s.flashes = append(s.flashes, foodTalksFlash{ID: id, Title: f.Title, Language: "ZH", Content: f.Content, SourceURL: f.SourceURL,
		PublishStatus: status, PublishTime: time.Now().In(beijing.Zone).Format("2006-01-02 15:04:05")})
	if fault == "created" {
		return 0, errors.New("read tcp: i/o timeout")
	}
	return id, nil
}

func (s *fakeContribSite) GetFlash(_ context.Context, id int64) (foodTalksFlash, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.flashGetFails > 0 {
		s.flashGetFails--
		return foodTalksFlash{}, errors.New("读回超时")
	}
	for _, f := range s.flashes {
		if f.ID == id {
			return f, nil
		}
	}
	return foodTalksFlash{}, &foodTalksAPIError{Code: 500, Msg: "快讯不存在"}
}

func (s *fakeContribSite) SearchFlashes(_ context.Context, title string, _ int) ([]foodTalksFlash, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []foodTalksFlash
	for i := len(s.flashes) - 1; i >= 0; i-- { // 和真接口一样新的在前、标题模糊匹配
		if f := s.flashes[i]; title == "" || strings.Contains(f.Title, title) {
			out = append(out, f)
		}
	}
	return out, nil
}

func (s *fakeContribSite) flashSnapshot() ([]foodTalksFlash, []foodTalksNewFlash) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]foodTalksFlash(nil), s.flashes...), append([]foodTalksNewFlash(nil), s.flashCreates...)
}

func (s *fakeContribSite) CreateNews(_ context.Context, n foodTalksNews) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if n.ID != 0 {
		return 0, errors.New("新建不能带编号")
	}
	if s.newsRejected {
		s.newsRejected = false
		return 0, &foodTalksAPIError{Code: 500, Msg: "内容不合规"}
	}
	s.nextID++
	n.ID = s.nextID
	s.save(n)
	return n.ID, nil
}

func (s *fakeContribSite) UpdateNews(_ context.Context, n foodTalksNews) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.news[n.ID]; !ok {
		return fmt.Errorf("没有 %d", n.ID)
	}
	s.save(n)
	return nil
}

func (s *fakeContribSite) save(n foodTalksNews) {
	if s.news == nil {
		s.news = map[int64]foodTalksNewsDetail{}
	}
	s.writes = append(s.writes, n)
	s.news[n.ID] = foodTalksNewsDetail{ID: n.ID, Title: n.Title, Content: n.Content, PublishStatus: n.PublishStatus, CoverImg: n.CoverImg}
}

func (s *fakeContribSite) GetNews(_ context.Context, id int64) (foodTalksNewsDetail, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, ok := s.news[id]
	if !ok {
		return d, fmt.Errorf("没有 %d", id)
	}
	return d, nil
}

func (s *fakeContribSite) PreviewToken(context.Context, int64) (string, error) { return "tok", nil }

func (s *fakeContribSite) snapshot() []foodTalksNews {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]foodTalksNews(nil), s.writes...)
}

// fakeContribCards 投稿卡的群：发卡、改卡同快讯，另记往发卡应用传了几张图。
type fakeContribCards struct {
	*fakeFlashCards
	app     string
	uploads [][]byte
}

func (c *fakeContribCards) appID() (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.app == "" {
		return "cli_contrib_test", nil
	}
	return c.app, nil
}

func (c *fakeContribCards) uploadImage(_ context.Context, data []byte) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.uploads = append(c.uploads, data)
	return fmt.Sprintf("img_v3_contrib_%d", len(c.uploads)), nil
}

func (c *fakeContribCards) uploadCount() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.uploads)
}

type contribTestEnv struct {
	line  contribLine
	p     *contribPipeline
	site  *fakeContribSite
	cards *fakeContribCards
	files map[string][]byte
	mu    sync.Mutex
}

func newContribTestEnv(t *testing.T) *contribTestEnv {
	return newContribTestEnvOn(t, contribLineTest)
}

// newContribTestEnvOn 某一条线，FoodTalks 换成假的、状态推送不真推。
func newContribTestEnvOn(t *testing.T, line contribLine) *contribTestEnv {
	t.Helper()
	line.callbackURL = "http://127.0.0.1:1/internal/contrib/status" // 测试里不真推
	env := &contribTestEnv{line: line, site: &fakeContribSite{}, cards: &fakeContribCards{fakeFlashCards: &fakeFlashCards{chat: "oc_contrib_test"}}, files: map[string][]byte{}}
	p := newContribPipeline(line, newContribJobStore(line, filepath.Join(t.TempDir(), line.jobsFile)), foodTalksClients{})
	p.site = func() (contribSiteAPI, error) { return env.site, nil }
	p.cards = env.cards
	p.render = func(_ context.Context, c contribContent, _ contribMember, ref contribImageRef) (publishRenderResult, error) {
		var b strings.Builder
		for _, blk := range c.layoutBlocks(ref) {
			switch blk.K {
			case "img":
				b.WriteString(`<p><img src="` + blk.Src + `"></p>`)
			case "video":
				b.WriteString(`<p><video src="` + blk.Src + `" poster="` + blk.Poster + `"></video></p>`)
			case "txt", "li":
				b.WriteString("<p>" + inlinePlainText(blk.Text, blk.Runs) + "</p>")
			default:
				b.WriteString("<p>" + blk.Text + "</p>")
			}
		}
		return publishRenderResult{HTML: b.String(), OutputHash: publishRenderOutputHash(b.String())}, nil
	}
	p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) {
		return riskcheck.Assessment{Level: riskcheck.LevelPass}, nil
	}
	p.fetchImage = func(_ context.Context, u string) ([]byte, error) {
		env.mu.Lock()
		defer env.mu.Unlock()
		if b, ok := env.files[u]; ok {
			return b, nil
		}
		return nil, errors.New("HTTP 404")
	}
	p.storeImage = func(_ context.Context, name, _ string, data []byte) (string, error) {
		env.mu.Lock()
		defer env.mu.Unlock()
		u := "https://oss.example.com/" + name
		env.files[u] = append([]byte(nil), data...)
		return u, nil
	}
	// 视频转存的真流程（取、对指纹、预签名直传、读回）由 TestContribVideoMirror 考，这里只按指纹搬一份。
	p.mirrorVideo = func(_ context.Context, name string, v contribVideo) (string, error) {
		env.mu.Lock()
		defer env.mu.Unlock()
		data, ok := env.files[v.URL]
		if !ok {
			return "", errors.New("HTTP 404")
		}
		if sha256Hex(data) != v.SHA256 {
			return "", fmt.Errorf("%w：视频取回来的和交稿时记的不一样", errContribNeedsPerson)
		}
		u := "https://oss.example.com/" + name + ".mp4"
		env.files[u] = append([]byte(nil), data...)
		return u, nil
	}
	env.p = p
	t.Cleanup(p.Stop)
	return env
}

// contribPNG 一张真封面（900×500 的 PNG），卡上要裁成缩略图。
var contribPNG = func() []byte {
	img := image.NewRGBA(image.Rect(0, 0, 900, 500))
	for x := 0; x < 900; x++ {
		for y := 0; y < 500; y++ {
			img.Set(x, y, color.RGBA{R: uint8(x / 4), G: 120, B: uint8(y / 2), A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		panic(err)
	}
	return buf.Bytes()
}()
var contribJPG = []byte("\xff\xd8\xff\xe0-body-image")
var contribPosterJPG = []byte("\xff\xd8\xff\xe0-video-poster")

// contribMP4 开头是 mp4 的 ftyp 盒子，浏览器和 Go 都认成 video/mp4。
var contribMP4 = append([]byte("\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"), bytes.Repeat([]byte("frame"), 2000)...)

// sub 一版投稿：图在投稿系统的审稿图地址上，sha256 记着。
func (env *contribTestEnv) sub(t *testing.T, version int, title string) contribSubmission {
	t.Helper()
	vec := loadContribVector(t)
	c, err := parseContribContent(vec.Content, contribRefStored)
	if err != nil {
		t.Fatal(err)
	}
	if title != "" {
		c.Title = title
	}
	images := map[string]contribImage{}
	review := func(id string, data []byte) string {
		u := fmt.Sprintf("https://%s%sd_test/%d/%s?sig=ab&x=1", contribSiteHost, env.line.reviewImagePrefix, version, id)
		env.mu.Lock()
		env.files[u] = data
		env.mu.Unlock()
		return u
	}
	for id, data := range map[string][]byte{"img_cover01": contribPNG, "img_body01": contribJPG, "img_poster01": contribPosterJPG} {
		images[id] = contribImage{URL: review(id, data), SHA256: sha256Hex(data), Width: 10, Height: 10}
	}
	videos := map[string]contribVideo{"vid_clip01": {URL: review("vid_clip01", contribMP4), SHA256: sha256Hex(contribMP4),
		Size: int64(len(contribMP4)), Width: 1280, Height: 720}}
	return contribSubmission{DraftID: "d_test", Version: version, Hash: c.hash(),
		Member: contribMember{Issuer: "fbif", ID: "m1", Name: "李四", Company: "示例食品有限公司"}, Content: c, Images: images, Videos: videos}
}

func waitContribStage(t *testing.T, p *contribPipeline, id int64, stage string) contribJob {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		job, err := p.store.byID(id)
		if err != nil {
			t.Fatal(err)
		}
		if job.Stage == stage && !p.Busy(id) {
			return job
		}
		if time.Now().After(deadline) {
			t.Fatalf("投稿 #%d 等不到 %s，现在是 %s（%s）", id, stage, job.Stage, job.Error)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func contribSnapshotStatus(t *testing.T, j contribJob) contribState {
	t.Helper()
	var s contribState
	if err := json.Unmarshal(j.StatusCallback.Snapshot, &s); err != nil {
		t.Fatal(err)
	}
	return s
}

func TestContribSubmitToPublishOnTestSite(t *testing.T) {
	env := newContribTestEnv(t)
	job, changed, err := env.p.submit(env.sub(t, 1, ""))
	if err != nil || !changed {
		t.Fatalf("收稿 %v %v", changed, err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	writes := env.site.snapshot()
	if len(writes) != 1 || writes[0].PublishStatus != foodTalksPublishStatusDraft || writes[0].ID != 1 {
		t.Fatalf("应该在测试站建一篇隐藏草稿：%+v", writes)
	}
	draft := writes[0]
	if !strings.Contains(draft.Content, "https://mp.foodtalks.cn/test/files/review/d_test/1/img_body01?sig=ab&amp;x=1") ||
		strings.Contains(draft.Content, contribImagePlaceholder) || !strings.HasPrefix(draft.CoverImg, "https://mp.foodtalks.cn/test/files/review/") {
		t.Fatalf("草稿里的图应该是投稿系统的审稿图地址：%s / %s", draft.Content, draft.CoverImg)
	}
	if !strings.Contains(draft.Content, `<video src="https://mp.foodtalks.cn/test/files/review/d_test/1/vid_clip01?sig=ab&amp;x=1" poster="https://mp.foodtalks.cn/test/files/review/d_test/1/img_poster01?sig=ab&amp;x=1"`) ||
		strings.Contains(draft.Content, contribVideoPlaceholder) {
		t.Fatalf("草稿里的视频和视频封面也用审稿地址：%s", draft.Content)
	}
	if draft.SourceType != contribCategorySourceType || draft.SourceName != "示例食品有限公司" || draft.Author != "张三" {
		t.Fatalf("来源、作者不对：%+v", draft)
	}
	if env.cards.sentCount() != 1 || job.CardBatch != 1 || job.CardChatID != "oc_contrib_test" {
		t.Fatalf("应该发一张卡：%d 张，批次 %d", env.cards.sentCount(), job.CardBatch)
	}
	if job.FinalHash == "" || job.FinalHash != contribFinalHash(job) {
		t.Fatal("整套待发内容的指纹没记上")
	}
	if s := contribSnapshotStatus(t, job); s.Status != "pending" || s.Version != 1 || s.Hash != job.Hash {
		t.Fatalf("客户看到的应是待审核：%+v", s)
	}

	if _, err := env.p.approve(job.ID, 1, 0, "ou_reviewer"); err == nil {
		t.Fatal("旧批次的卡不该认")
	}
	if _, err := env.p.approve(job.ID, 1, 1, "ou_reviewer"); err != nil {
		t.Fatal(err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStagePublished)
	writes = env.site.snapshot()
	last := writes[len(writes)-1]
	if last.PublishStatus != foodTalksPublishStatusPublished || last.ID != 1 {
		t.Fatalf("应该公开同一篇：%+v", last)
	}
	if strings.Contains(last.Content, "mp.foodtalks.cn") || strings.Contains(last.Content, contribImagePlaceholder) ||
		!strings.Contains(last.Content, "https://oss.example.com/contrib-d_test-img_body01.jpg") ||
		last.CoverImg != "https://oss.example.com/contrib-d_test-img_cover01.png" {
		t.Fatalf("公开的图应该全换成图床地址：%s / %s", last.Content, last.CoverImg)
	}
	if !strings.Contains(last.Content, `<video src="https://oss.example.com/contrib-d_test-vid_clip01.mp4" poster="https://oss.example.com/contrib-d_test-img_poster01.jpg"`) {
		t.Fatalf("公开的视频和视频封面也换成图床地址：%s", last.Content)
	}
	if job.ArticleURL != foodTalksTestFrontURL+"/news/1" || len(job.Mirrored) != 3 || len(job.MirroredVideos) != 1 {
		t.Fatalf("文章链接 %s，转存 %v %v", job.ArticleURL, job.Mirrored, job.MirroredVideos)
	}
	if s := contribSnapshotStatus(t, job); s.Status != "published" || s.URL != job.ArticleURL || s.Reason != "" {
		t.Fatalf("客户看到的应是已发布：%+v", s)
	}
	if job.StatusCallback.Seq != 3 {
		t.Fatalf("待审核、发布中、已发布三次，序号 %d", job.StatusCallback.Seq)
	}
}

func TestContribReturnThenNewVersionUpdatesSameDraft(t *testing.T) {
	env := newContribTestEnv(t)
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	if _, _, err := env.p.store.submit(env.sub(t, 2, "改过的标题")); !errors.Is(err, errContribNotReturned) {
		t.Fatalf("待审核时不收新版本：%v", err)
	}
	if _, err := env.p.returnForRevision(job.ID, 1, 1, " ", "ou_reviewer"); err == nil {
		t.Fatal("拒绝不写原因不该认")
	}
	job, err := env.p.returnForRevision(job.ID, 1, 1, "补一张产品图", "ou_reviewer")
	if err != nil {
		t.Fatal(err)
	}
	if s := contribSnapshotStatus(t, job); s.Status != "returned" || s.Reason != "补一张产品图" {
		t.Fatalf("客户应看到退回和原因：%+v", s)
	}
	if _, _, err := env.p.store.submit(env.sub(t, 1, "又一个标题")); !errors.Is(err, errContribVersionConflict) {
		t.Fatalf("同一版不同内容应拒：%v", err)
	}
	same, changed, err := env.p.store.submit(env.sub(t, 1, ""))
	if err != nil || changed || same.Stage != contribStageReturned {
		t.Fatalf("同版同哈希回原样：%v %v %s", changed, err, same.Stage)
	}
	job, changed, err = env.p.submit(env.sub(t, 2, "改过的标题"))
	if err != nil || !changed {
		t.Fatal(changed, err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	writes := env.site.snapshot()
	if len(writes) != 2 || writes[1].ID != 1 || writes[1].Title != "改过的标题" || writes[1].PublishStatus != foodTalksPublishStatusDraft {
		t.Fatalf("第二版应该更新同一篇草稿：%+v", writes)
	}
	if job.CardBatch != 2 || env.cards.sentCount() != 2 {
		t.Fatalf("换版要发新卡：批次 %d，%d 张", job.CardBatch, env.cards.sentCount())
	}
	if _, err := env.p.approve(job.ID, 1, 1, "ou_reviewer"); err == nil {
		t.Fatal("旧版本的卡不该认")
	}
	if _, _, err := env.p.store.submit(env.sub(t, 1, "")); !errors.Is(err, errContribStaleVersion) {
		t.Fatalf("旧版本应拒：%v", err)
	}
}

// 拒绝、改了再交、再拒绝、第三次交、通过（用户 2026-12-01）：每次新交的卡标第几次提交，列出之前每次拒绝的原因；
// 投稿站每次都收到拒绝和原因，最后收到已发布。
func TestContribThreeRoundsShowEarlierReturns(t *testing.T) {
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "")
	env := newContribTestEnv(t)
	click := func(job contribJob, action string, form map[string]any) reviewCardOutcome {
		t.Helper()
		b, _ := json.Marshal(map[string]any{"action": action, "line": "test", "contrib_id": job.ID, "version": job.Version, "batch": job.CardBatch})
		out, handled := contribLines{env.p}.cardAction(cardEvent{actor: "ou_abcdefghijklmnop", chat: "oc_contrib_test", value: b, form: form}, opsCardAllowed)
		if !handled {
			t.Fatalf("%s 没被投稿卡接走", action)
		}
		return out
	}
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	first := contribCardText(t, env.p.card(job))
	if strings.Contains(first, "次提交") || strings.Contains(first, "之前拒绝的原因") {
		t.Fatalf("第一次提交不标次数、没有之前的原因：%s", first)
	}
	if !strings.Contains(first, "拒绝原因") {
		t.Fatalf("原因框一开始就在卡上：%s", first)
	}
	if out := click(job, contribCardActionReturn, map[string]any{contribReasonField: "  "}); out.toastType != "error" || !strings.Contains(out.toastContent, "先写拒绝原因") || out.card != nil {
		t.Fatalf("拒绝不写原因回提示、卡不变：%+v", out)
	}
	if out := click(job, contribCardActionReturn, nil); out.toastType != "error" || out.card != nil {
		t.Fatalf("框没带值也只回提示：%+v", out)
	}
	if out := click(job, contribCardActionReturn, map[string]any{contribReasonField: "补一张产品图"}); out.toastType != "success" || !strings.Contains(contribCardText(t, out.card), "拒绝了：补一张产品图") {
		t.Fatalf("拒绝成了，卡上写谁拒绝、原因：%+v", out)
	}
	job, _ = env.p.store.byID(job.ID)
	if s := contribSnapshotStatus(t, job); s.Status != "returned" || s.Reason != "补一张产品图" {
		t.Fatalf("投稿站要收到拒绝和原因：%+v", s)
	}

	job, _, _ = env.p.submit(env.sub(t, 2, "第二次的标题"))
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	env.cards.mu.Lock()
	for _, card := range env.cards.updated {
		if text := contribCardText(t, card); strings.Contains(text, "已作废") {
			t.Fatalf("上一版的卡已经拒绝了，交新版不该把它改成作废：%s", text)
		}
	}
	env.cards.mu.Unlock()
	if out := click(contribJob{ID: job.ID, Version: 1, CardBatch: 1}, contribCardActionReturn, map[string]any{contribReasonField: "旧卡"}); out.card != nil || out.toastType != "error" {
		t.Fatalf("点上一版那张卡只回提示，不把现在的卡画过去：%+v", out)
	}
	second := contribCardText(t, env.p.card(job))
	for _, want := range []string{"第 2 次提交", "之前拒绝的原因", "第 1 次：补一张产品图"} {
		if !strings.Contains(second, want) {
			t.Fatalf("第二次提交的卡上缺 %s：%s", want, second)
		}
	}
	if s := contribSnapshotStatus(t, job); s.Status != "pending" || s.Reason != "" {
		t.Fatalf("交了新版投稿站看到审核中、不带旧原因：%+v", s)
	}
	click(job, contribCardActionReturn, map[string]any{contribReasonField: "数据要写出处"})

	job, _, _ = env.p.submit(env.sub(t, 3, "第三次的标题"))
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	third := contribCardText(t, env.p.card(job))
	for _, want := range []string{"第 3 次提交", "第 1 次：补一张产品图", "第 2 次：数据要写出处"} {
		if !strings.Contains(third, want) {
			t.Fatalf("第三次提交的卡上缺 %s：%s", want, third)
		}
	}
	if out := click(job, contribCardActionApprove, nil); out.toastType != "success" {
		t.Fatalf("第三次审核通过：%+v", out)
	}
	job = waitContribStage(t, env.p, job.ID, contribStagePublished)
	if s := contribSnapshotStatus(t, job); s.Status != "published" || s.Version != 3 || len(job.Returns) != 2 {
		t.Fatalf("投稿站收到第三版已发布，拒绝记录留着：%+v，%d 条", s, len(job.Returns))
	}
	if env.cards.sentCount() != 3 {
		t.Fatalf("三次提交三张卡：%d", env.cards.sentCount())
	}
}

func TestContribStopsWhenDraftTouchedInAdmin(t *testing.T) {
	env := newContribTestEnv(t)
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	env.site.mu.Lock()
	d := env.site.news[job.NewsID]
	d.Content += "<p>编辑在后台加的一段</p>"
	env.site.news[job.NewsID] = d
	env.site.mu.Unlock()
	if _, err := env.p.approve(job.ID, 1, 1, "ou_reviewer"); err != nil {
		t.Fatal(err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStageFailed)
	if !strings.Contains(job.Error, "有人改过") {
		t.Fatalf("应该停下等人核对：%s", job.Error)
	}
	for _, w := range env.site.snapshot() {
		if w.PublishStatus == foodTalksPublishStatusPublished {
			t.Fatal("后台改过的不该覆盖公开")
		}
	}
	if s := contribSnapshotStatus(t, job); s.Status != "publishing" {
		t.Fatalf("发布那步出错客户仍看到发布中：%+v", s)
	}
}

// 建草稿后台回业务错（HTTP 200、code≠0）：和文章那条线一样停下等人核对，不自己重来（2026-12-15 用户选「都停下等人核对」；
// 以前放掉意图、过几分钟自己再建）。客户仍看到待审核，监控按投稿要找人报，人核对后点重跑才再建。
func TestContribCreateBusinessErrorWaitsForPerson(t *testing.T) {
	env := newContribTestEnv(t)
	env.site.mu.Lock()
	env.site.newsRejected = true
	env.site.mu.Unlock()
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	job = waitContribStage(t, env.p, job.ID, contribStageFailed)
	if job.FailedStage != contribStageStaging || job.StagingIntentAt == "" || job.RetryAt != "" ||
		job.Error != "建FoodTalks 测试站草稿：FoodTalks 业务错误 code=500 msg=内容不合规" {
		t.Fatalf("业务错要停下等人、留着建稿意图、原话不变：%+v", job)
	}
	if n := (contribLines{env.p}).monitoringFailures(); n != 1 {
		t.Fatalf("要找人的投稿监控要报：%d", n)
	}
	if s := contribSnapshotStatus(t, job); s.Status != "pending" {
		t.Fatalf("客户仍看到待审核：%+v", s)
	}
	if _, err := env.p.Retry(job.ID); err != nil {
		t.Fatal(err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	if job.NewsID != 1 {
		t.Fatalf("人点重跑后只建一次：%+v", job)
	}
}

func TestContribImageMustMatchSHA256(t *testing.T) {
	env := newContribTestEnv(t)
	sub := env.sub(t, 1, "")
	job, _, _ := env.p.submit(sub)
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	env.mu.Lock()
	env.files[sub.Images["img_body01"].URL] = []byte("\xff\xd8\xff\xe0-换掉了")
	env.mu.Unlock()
	if _, err := env.p.approve(job.ID, 1, 1, "ou_reviewer"); err != nil {
		t.Fatal(err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStageFailed)
	if !strings.Contains(job.Error, "不一样") {
		t.Fatalf("图换了应该停下：%s", job.Error)
	}
	for _, w := range env.site.snapshot() {
		if w.PublishStatus == foodTalksPublishStatusPublished {
			t.Fatal("图对不上不该公开")
		}
	}
}

// TestContribRiskTimeoutStillSendsCard 风险检查查不成不挡出卡（2026-12-03 测试站 #10：8600 字、100 行的表，
// MiMo 三次都没在时限内答完，投稿线自己另写的「查不成整篇重试」让它一直没出卡）。和文章、快讯同一道 riskcheck.OrFallback：
// 卡照发、写明检查没做完，人照样能审。
func TestContribRiskTimeoutStillSendsCard(t *testing.T) {
	env := newContribTestEnv(t)
	env.p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) {
		return riskcheck.Assessment{}, fmt.Errorf("读 MiMo 响应失败: %w", context.DeadlineExceeded)
	}
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	if env.cards.sentCount() != 1 || job.Failures != 0 {
		t.Fatalf("查不成也要出一张卡、不算失败：%d 张，失败 %d 次（%s）", env.cards.sentCount(), job.Failures, job.Error)
	}
	if job.Risk == nil || !riskcheck.HasSystemFailure(job.Risk.Items) {
		t.Fatalf("卡上要写明检查没做完：%+v", job.Risk)
	}
	if text := contribCardText(t, env.p.card(job)); !strings.Contains(text, "风险检查没做完") || !strings.Contains(text, "人工通读") {
		t.Fatalf("卡上要说检查没做完、请人通读：%s", text)
	}
	if _, err := env.p.approve(job.ID, 1, 1, "ou_reviewer"); err != nil {
		t.Fatalf("检查没做完的，人看过照样能通过：%v", err)
	}
	waitContribStage(t, env.p, job.ID, contribStagePublished)
}

// TestContribThreeFailuresAlert 投稿自己重试连着失败 3 次就进监控告警（contrib_failed），这一类一出现就叫醒看门狗发卡片
// 找人，只在变坏那一刻叫一次；以前要等 24 小时放弃才算失败，#10 卡了半天没人知道。
func TestContribThreeFailuresAlert(t *testing.T) {
	env := newContribTestEnv(t)
	env.p.render = func(context.Context, contribContent, contribMember, contribImageRef) (publishRenderResult, error) {
		return publishRenderResult{}, errors.New("渲染服务连不上")
	}
	var writes atomic.Int32
	env.p.store.Written = func() { writes.Add(1) }
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	deadline := time.Now().Add(5 * time.Second)
	for job.Failures < 1 {
		if time.Now().After(deadline) {
			t.Fatalf("等不到第一次失败：%+v", job)
		}
		time.Sleep(10 * time.Millisecond)
		job, _ = env.p.store.byID(job.ID)
	}
	lines := contribLines{env.p}
	for want := 2; want <= 3; want++ {
		if n := lines.monitoringFailures(); n != 0 {
			t.Fatalf("连着失败 %d 次还不该找人：%d", want-1, n)
		}
		env.p.Fail(job, errors.New("渲染服务连不上"))
		job, _ = env.p.store.byID(job.ID)
	}
	if job.Failures != 3 || job.Stage != contribStageReceived {
		t.Fatalf("应该第 3 次失败、还在自己重试：%+v", job)
	}
	if n := lines.monitoringFailures(); n != 1 {
		t.Fatalf("连着失败 3 次要找人：%d", n)
	}
	if writes.Load() == 0 {
		t.Fatal("投稿任务库写盘要叫一下监控重算，看门狗才能在变坏那一刻被叫醒")
	}
	status := currentPublishMonitoring(newPublishJobStore(t.TempDir()+"/jobs.json"), false, publishLineFailures{Contrib: 1}, time.Now())
	if !containsString(status.AlertIssues, "contrib_failed:1") || status.AlertHints["contrib_failed:1"].Action == "" {
		t.Fatalf("要有 contrib_failed 告警和怎么办：%v %v", status.AlertIssues, status.AlertHints)
	}
}

func TestContribRiskBlockCannotApprove(t *testing.T) {
	env := newContribTestEnv(t)
	env.p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) {
		return riskcheck.Assessment{Level: riskcheck.LevelBlock, Items: []riskcheck.Item{{Category: riskcheck.CategoryCompliance, Level: riskcheck.LevelBlock, Evidence: "治愈糖尿病", Reason: "疾病功效宣称"}}}, nil
	}
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	if _, err := env.p.approve(job.ID, 1, 1, "ou_reviewer"); err == nil {
		t.Fatal("风险判了不能发的不该通过")
	}
	card, _ := json.Marshal(env.p.card(job))
	if bytes.Contains(card, []byte(contribCardActionApprove)) {
		t.Fatal("卡上不该有通过按钮")
	}
}

// contribCardText 卡片里所有字连成一串，好查有没有某句话。
func contribCardText(t *testing.T, card map[string]any) string {
	t.Helper()
	raw, err := json.Marshal(card)
	if err != nil {
		t.Fatal(err)
	}
	var b strings.Builder
	dec := json.NewDecoder(bytes.NewReader(raw))
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		if s, ok := tok.(string); ok {
			b.WriteString(s + "\n")
		}
	}
	return b.String()
}

// contribCardFind 找第一个满足条件的组件。
func contribCardFind(node any, match func(map[string]any) bool) map[string]any {
	switch v := node.(type) {
	case map[string]any:
		if match(v) {
			return v
		}
		for _, child := range v {
			if found := contribCardFind(child, match); found != nil {
				return found
			}
		}
	case []any:
		for _, child := range v {
			if found := contribCardFind(child, match); found != nil {
				return found
			}
		}
	case []map[string]any:
		for _, child := range v {
			if found := contribCardFind(child, match); found != nil {
				return found
			}
		}
	}
	return nil
}

// 投稿卡照审核人要干的事排（用户 2026-12-01：「卡片不好看」）：头部是站点、状态和投稿公司、投稿人，
// 不出内部编号；稿件是封面、标题（点开看预览）、摘要、类型，署名和投稿人不同才写；风险结论一块底色，
// 卡上看不到的记录不提；只有两个按钮：审核通过（主按钮）、拒绝。
func TestContribCardLayout(t *testing.T) {
	t.Setenv("AUTH_SESSION_SECRET", "contrib-card-test-secret")
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "")
	env := newContribTestEnv(t)
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	card := env.p.card(job)
	text := contribCardText(t, card)

	header := card["header"].(map[string]any)
	if sub := header["subtitle"].(map[string]any)["content"]; sub != "示例食品有限公司 李四" {
		t.Fatalf("副标题要是投稿公司和投稿人：%v", sub)
	}
	tags, _ := json.Marshal(header["text_tag_list"])
	if !strings.Contains(string(tags), "待审核") || strings.Contains(string(tags), "版") {
		t.Fatalf("第一版只标待审核：%s", tags)
	}
	for _, want := range []string{"行业趋势", "署名 张三", "一句话摘要", "](" + feishucard.SafeURL(contribPreviewURL("test", job.ID, job.Version)) + ")", "风险检查通过"} {
		if !strings.Contains(text, want) {
			t.Fatalf("投稿卡上缺 %s：%s", want, text)
		}
	}
	for _, gone := range []string{"#" + fmt.Sprint(job.ID), "来源 示例食品有限公司", "投稿人：", "风险检查记录", "预览效果"} {
		if strings.Contains(text, gone) {
			t.Fatalf("投稿卡上不该有 %s：%s", gone, text)
		}
	}
	cover := contribCardFind(card["body"], func(m map[string]any) bool { return m["tag"] == "img" })
	if cover == nil || cover["img_key"] != job.CardCover.Key || job.CardCover.Key == "" {
		t.Fatalf("卡上要有封面缩略图：%v，%+v", cover, job.CardCover)
	}
	risk := contribCardFind(card["body"], func(m map[string]any) bool { return m["background_style"] != nil })
	if risk == nil || risk["background_style"] != "green-50" {
		t.Fatalf("风险通过是绿底一块：%v", risk)
	}
	var buttons []map[string]any
	contribCardFind(card["body"], func(m map[string]any) bool {
		if m["tag"] == "button" {
			buttons = append(buttons, m)
		}
		return false
	})
	if len(buttons) != 2 {
		t.Fatalf("两个按钮：%d", len(buttons))
	}
	for i, want := range [][2]string{{"审核通过", "primary_filled"}, {"拒绝", "default"}} {
		if got := buttons[i]["text"].(map[string]any)["content"]; got != want[0] || buttons[i]["type"] != want[1] {
			t.Fatalf("第 %d 个按钮应是 %s（%s）：%v %v", i+1, want[0], want[1], got, buttons[i]["type"])
		}
	}
	if buttons[0]["confirm"] == nil {
		t.Fatal("审核通过要二次确认")
	}
	form := contribCardFind(card["body"], func(m map[string]any) bool { return m["tag"] == "form" })
	if form == nil {
		t.Fatalf("按钮在表单里：%v", card)
	}
	input := contribCardFind(form, func(m map[string]any) bool { return m["tag"] == "input" })
	if input == nil || input["required"] != nil || input["name"] != contribReasonField {
		t.Fatalf("表单里有拒绝原因框、不设必填（设了会拦审核通过）：%v", input)
	}
	for _, btn := range buttons {
		if btn["form_action_type"] != "submit" {
			t.Fatalf("两个按钮都是表单提交：%v", btn)
		}
	}
}

// 风险三档用颜色分：要人核对橙、不能发红（没有发布按钮）；已证实的问题最多 3 条短句在卡上，
// 其余（第 4 条起、待核）折叠在同一块里，折叠标题写条数（红线 35）。
func TestContribCardRiskTiers(t *testing.T) {
	job := contribJob{ID: 7, Version: 2, Stage: contribStageAwaitingReview, CardBatch: 1,
		Member:  contribMember{Name: "李四", Company: "示例食品有限公司"},
		Content: contribContent{Title: "标题", Subtype: "deep_dive", Author: "李四", SourceName: "示例食品有限公司"}}
	item := func(category, certainty, reason string) riskcheck.Item {
		return riskcheck.Item{Category: category, Level: riskcheck.LevelWarning, Certainty: certainty, Reason: reason}
	}
	job.Risk = &riskcheck.Assessment{Level: riskcheck.LevelWarning, Headline: "一句话结论", Items: []riskcheck.Item{
		item(riskcheck.CategoryNumber, riskcheck.CertaintyConfirmed, "第一条"),
		item(riskcheck.CategoryNumber, riskcheck.CertaintyConfirmed, "第二条"),
		item(riskcheck.CategoryNumber, riskcheck.CertaintyConfirmed, "第三条"),
		item(riskcheck.CategoryNumber, riskcheck.CertaintyConfirmed, "第四条"),
		item(riskcheck.CategoryIntegrity, riskcheck.CertaintyConfirmed, "成稿待核"),
	}}
	card := buildContribCard(job, contribLineTest, "https://example.com/preview")
	risk := contribCardFind(card["body"], func(m map[string]any) bool { return m["background_style"] != nil })
	if risk == nil || risk["background_style"] != "orange-50" {
		t.Fatalf("要人核对是橙底：%v", risk)
	}
	panel := contribCardFind(risk, func(m map[string]any) bool { return m["tag"] == "collapsible_panel" })
	if panel == nil || panel["expanded"] != false {
		t.Fatalf("其余要折叠：%v", risk)
	}
	folded, outside := contribCardText(t, panel), contribCardText(t, risk)
	if !strings.Contains(folded, "另有 2 条待核") || !strings.Contains(folded, "第四条") || !strings.Contains(folded, "成稿待核") {
		t.Fatalf("折叠里是第四条和待核：%s", folded)
	}
	for _, want := range []string{"要人核对", "- 第一条", "- 第二条", "- 第三条"} {
		if !strings.Contains(outside, want) {
			t.Fatalf("卡上要有 %s：%s", want, outside)
		}
	}
	if strings.Contains(strings.Replace(outside, folded, "", 1), "第四条") || strings.Contains(outside, "一句话结论") {
		t.Fatalf("已证实的问题卡上最多 3 条，有问题就不再放一句话结论：%s", outside)
	}
	tags, _ := json.Marshal(card["header"].(map[string]any)["text_tag_list"])
	if !strings.Contains(string(tags), "第 2 次提交") {
		t.Fatalf("第二次提交要标出来：%s", tags)
	}
	if text := contribCardText(t, card); strings.Contains(text, "署名") || strings.Contains(text, "来源 ") || !strings.Contains(text, "深度观察") {
		t.Fatalf("署名、来源和投稿人、公司一样就不写，类型要写：%s", text)
	}

	job.Risk = &riskcheck.Assessment{Level: riskcheck.LevelBlock, Headline: "名称写错了，不能发"}
	card = buildContribCard(job, contribLineTest, "https://example.com/preview")
	risk = contribCardFind(card["body"], func(m map[string]any) bool { return m["background_style"] != nil })
	if text := contribCardText(t, card); risk["background_style"] != "red-50" || !strings.Contains(text, "不能发") ||
		!strings.Contains(text, "名称写错了，不能发") || strings.Contains(text, contribCardActionApprove) {
		t.Fatalf("不能发是红底、写原因、没有发布按钮：%s", text)
	}

	job.Risk = &riskcheck.Assessment{Level: riskcheck.LevelWarning, Headline: "风险检查未完成，请人工通读", Items: []riskcheck.Item{
		{Category: riskcheck.CategorySystem, Level: riskcheck.LevelWarning, Certainty: riskcheck.CertaintyUnverified, Evidence: "模型没回"},
	}}
	if text := contribCardText(t, buildContribCard(job, contribLineTest, "")); !strings.Contains(text, "风险检查没做完") {
		t.Fatalf("没查成要说没做完：%s", text)
	}
}

// 封面缩略图发卡前传一次（卡片回调要当场回新卡，不能现传图）：同一张封面、同一个应用不再传；
// 换了发卡应用要重传；取到的图和交稿时的摘要对不上就不带封面，卡照发。
func TestContribCardCoverUploadedOncePerApp(t *testing.T) {
	env := newContribTestEnv(t)
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	if env.cards.uploadCount() != 1 || job.CardCover.Key == "" || job.CardCover.App != "cli_contrib_test" {
		t.Fatalf("发卡前传一次封面：%d 次，%+v", env.cards.uploadCount(), job.CardCover)
	}
	thumb, _, err := image.DecodeConfig(bytes.NewReader(env.cards.uploads[0]))
	if err != nil || thumb.Width != contribCoverThumbWidth || thumb.Height != contribCoverThumbHeight {
		t.Fatalf("缩略图按列表比例裁：%+v %v", thumb, err)
	}
	env.p.stepCard(job)
	if env.cards.uploadCount() != 1 {
		t.Fatalf("同一个应用不再传：%d 次", env.cards.uploadCount())
	}
	env.cards.mu.Lock()
	env.cards.app = "cli_other_app"
	env.cards.mu.Unlock()
	job, _ = env.p.store.byID(job.ID)
	env.p.stepCard(job)
	job, _ = env.p.store.byID(job.ID)
	if env.cards.uploadCount() != 2 || job.CardCover.App != "cli_other_app" {
		t.Fatalf("换了应用要重传：%d 次，%+v", env.cards.uploadCount(), job.CardCover)
	}

	other := newContribTestEnv(t)
	sub := other.sub(t, 1, "")
	cover := sub.Images[sub.Content.CoverImageID]
	other.mu.Lock()
	var swapped bytes.Buffer // 审稿图地址上换了一张能解开的图，只是和交稿时的摘要对不上
	_ = png.Encode(&swapped, image.NewRGBA(image.Rect(0, 0, 50, 30)))
	other.files[cover.URL] = swapped.Bytes()
	other.mu.Unlock()
	bad, _, _ := other.p.submit(sub)
	bad = waitContribStage(t, other.p, bad.ID, contribStageAwaitingReview)
	if other.cards.uploadCount() != 0 || bad.CardCover.Key != "" || other.cards.sentCount() != 1 {
		t.Fatalf("封面对不上不带封面、卡照发：传 %d 次，%+v，发 %d 张", other.cards.uploadCount(), bad.CardCover, other.cards.sentCount())
	}
}

// 上线换了卡片样子（2026-12-01 按钮改成审核通过、拒绝）：群里没审完的投稿卡原位换新，不另发、批次不变；
// 样子没变的不动。
func TestContribRefreshesPendingCardWhenCardChanges(t *testing.T) {
	env := newContribTestEnv(t)
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	updates := func() int {
		env.cards.mu.Lock()
		defer env.cards.mu.Unlock()
		return len(env.cards.updated)
	}
	idle := func() contribJob {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for env.p.Busy(job.ID) {
			if time.Now().After(deadline) {
				t.Fatal("等不到这一条停下")
			}
			time.Sleep(10 * time.Millisecond)
		}
		got, err := env.p.store.byID(job.ID)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	got := idle()
	if got.CardHash == "" || got.CardHash != feishucard.Fingerprint(env.p.card(got)) {
		t.Fatalf("发卡后要记下卡的样子：%q", got.CardHash)
	}
	before := updates()
	env.p.Recover()
	idle()
	if n := updates(); n != before {
		t.Fatalf("样子没变不该动卡，改了 %d 次", n-before)
	}

	if _, err := env.p.store.Update(job.ID, func(j *contribJob) { j.CardHash = "旧样子" }); err != nil {
		t.Fatal(err)
	}
	env.p.Recover()
	deadline := time.Now().Add(5 * time.Second)
	for updates() == before {
		if time.Now().After(deadline) {
			t.Fatal("卡片样子变了，没审完的卡要原位换新")
		}
		time.Sleep(10 * time.Millisecond)
	}
	got = idle()
	if env.cards.sentCount() != 1 || got.CardBatch != 1 || got.CardHash != feishucard.Fingerprint(env.p.card(got)) {
		t.Fatalf("换新是原位改、批次不变、记下新样子：发了 %d 张，批次 %d，%q", env.cards.sentCount(), got.CardBatch, got.CardHash)
	}
}

// 卡片按钮只认发卡的那个群（或审核人名单），旧批次的卡点不动。
func TestContribCardActionChecksChatAndBatch(t *testing.T) {
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "")
	env := newContribTestEnv(t)
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	lines := contribLines{env.p}
	raw := func(action string, batch int) json.RawMessage {
		b, _ := json.Marshal(map[string]any{"action": action, "line": "test", "contrib_id": job.ID, "version": 1, "batch": batch})
		return b
	}
	if out, handled := lines.cardAction(cardEvent{actor: "ou_abcdefghijklmnop", chat: "oc_other", value: raw(contribCardActionApprove, 1)}, opsCardAllowed); !handled || out.toastType != "error" {
		t.Fatalf("别的群点不该认：%+v", out)
	}
	if out, _ := lines.cardAction(cardEvent{actor: "ou_abcdefghijklmnop", chat: "oc_contrib_test", value: raw(contribCardActionReturn, 1), form: map[string]any{contribReasonField: ""}}, opsCardAllowed); out.toastType != "error" {
		t.Fatalf("拒绝不写原因不该认：%+v", out)
	}
	if out, _ := lines.cardAction(cardEvent{actor: "ou_abcdefghijklmnop", chat: "oc_contrib_test", value: raw("contrib_return_form", 1)}, opsCardAllowed); out.toastType != "error" || out.card != nil {
		t.Fatalf("不认识的按钮只回提示：%+v", out)
	}
	if out, _ := lines.cardAction(cardEvent{actor: "ou_abcdefghijklmnop", chat: "oc_contrib_test", value: raw(contribCardActionReturn, 0), form: map[string]any{contribReasonField: "补图"}}, opsCardAllowed); out.toastType != "error" {
		t.Fatalf("旧批次的卡点不动：%+v", out)
	}
	if cardRouteClaimed(feishuCardActionApprove) != -1 {
		t.Fatal("文章卡的按钮不该被投稿接走")
	}
}

// ---------- 接口 ----------

func TestContribHTTPEntry(t *testing.T) {
	t.Setenv(contribLineTest.tokenEnv, "contrib-test-token-0123456789")
	env := newContribTestEnv(t)
	h := contribHandler(env.p)
	call := func(method, path, token string, body any) (int, map[string]any) {
		var r io.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			r = bytes.NewReader(b)
		}
		req := httptest.NewRequest(method, path, r)
		if token != "" {
			req.Header.Set(contribTokenHeader, token)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}
	sub := env.sub(t, 1, "")
	body := func(mut func(m map[string]any)) map[string]any {
		m := map[string]any{"draftId": sub.DraftID, "version": 1, "hash": sub.Hash, "member": sub.Member,
			"content": sub.Content, "images": sub.Images, "videos": sub.Videos}
		if mut != nil {
			mut(m)
		}
		return m
	}
	const tok = "contrib-test-token-0123456789"
	if code, _ := call("POST", "/api/contrib/v1/submissions", "", body(nil)); code != 401 {
		t.Fatalf("不带钥匙 %d", code)
	}
	if code, _ := call("POST", "/api/contrib/v1/submissions", "wrong-token-wrong-token-xxxx", body(nil)); code != 401 {
		t.Fatalf("钥匙错 %d", code)
	}
	if code, out := call("POST", "/api/contrib/v1/submissions", tok, body(func(m map[string]any) { m["hash"] = "sha256:00" })); code != 400 || out["error"] != "hash_mismatch" {
		t.Fatalf("哈希不对 %d %v", code, out)
	}
	if code, out := call("POST", "/api/contrib/v1/submissions", tok, body(func(m map[string]any) {
		imgs := map[string]contribImage{"img_cover01": sub.Images["img_cover01"]}
		m["images"] = imgs
	})); code != 400 || out["error"] != "images_mismatch" {
		t.Fatalf("少一张图 %d %v", code, out)
	}
	for name, mut := range map[string]func(m map[string]any){
		"不带视频清单": func(m map[string]any) { delete(m, "videos") },
		"多一段视频": func(m map[string]any) {
			m["videos"] = map[string]contribVideo{"vid_clip01": sub.Videos["vid_clip01"], "vid_extra": sub.Videos["vid_clip01"]}
		},
		"视频不在审稿地址": func(m map[string]any) {
			v := sub.Videos["vid_clip01"]
			v.URL = "https://example.com/a.mp4"
			m["videos"] = map[string]contribVideo{"vid_clip01": v}
		},
		"视频超过 200 兆": func(m map[string]any) {
			v := sub.Videos["vid_clip01"]
			v.Size = contribVideoMaxBytes + 1
			m["videos"] = map[string]contribVideo{"vid_clip01": v}
		},
	} {
		if code, out := call("POST", "/api/contrib/v1/submissions", tok, body(mut)); code != 400 || out["error"] != "videos_mismatch" {
			t.Fatalf("%s：%d %v", name, code, out)
		}
	}
	if code, out := call("POST", "/api/contrib/v1/submissions", tok, body(func(m map[string]any) { m["html"] = "<p>x</p>" })); code != 400 || out["error"] != "bad_request" {
		t.Fatalf("多带字段 %d %v", code, out)
	}
	if code, out := call("GET", "/api/contrib/v1/submissions/d_test", tok, nil); code != 404 || out["error"] != "not_found" {
		t.Fatalf("还没交 %d %v", code, out)
	}
	if code, out := call("POST", "/api/contrib/v1/submissions", tok, body(nil)); code != 200 || out["status"] != "pending" {
		t.Fatalf("收稿 %d %v", code, out)
	}
	if code, out := call("POST", "/api/contrib/v1/submissions", tok, body(nil)); code != 200 || out["status"] != "pending" {
		t.Fatalf("同版同哈希再交回原样 %d %v", code, out)
	}
	job, _ := env.p.store.byDraft("d_test")
	waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	if code, out := call("GET", "/api/contrib/v1/submissions/d_test", tok, nil); code != 200 || out["status"] != "pending" || out["seq"] != float64(1) || out["draftId"] != "d_test" {
		t.Fatalf("对账 %d %v", code, out)
	}
	if code, out := call("GET", "/api/contrib/v1/submissions/d_test/final", tok, nil); code != 200 || out["hash"] == "" ||
		!strings.Contains(out["html"].(string), contribImagePlaceholder+"img_body01") {
		t.Fatalf("最终稿 %d %v", code, out)
	}
	// 排版预览：占位地址进、占位地址出，不建单
	placeholders := strings.NewReplacer(contribImagePrefix, contribImagePlaceholder, contribVideoPrefix, contribVideoPlaceholder)
	preview := map[string]any{"content": json.RawMessage(placeholders.Replace(string(mustJSON(sub.Content)))), "member": sub.Member}
	if code, out := call("POST", "/api/contrib/v1/render", tok, preview); code != 200 || !strings.HasPrefix(out["hash"].(string), "sha256:") ||
		!strings.Contains(out["html"].(string), contribVideoPlaceholder+"vid_clip01") {
		t.Fatalf("排版预览（视频也用占位地址）%d %v", code, out)
	}
	if jobs, _ := env.p.store.List(); len(jobs) != 1 {
		t.Fatalf("排版预览不该建单：%d 条", len(jobs))
	}
	if code, _ := call("POST", "/api/publish/site-sync", tok, map[string]any{"url": "https://example.com"}); code != 404 {
		t.Fatalf("投稿入口上不该有别的接口：%d", code)
	}
}

func mustJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}

// 状态推回投稿系统：请求体就是那一份状态、序号填上，用 whsec_ 钥匙按 Standard Webhooks 签。
func TestContribStatusCallbackSignedWithWebhookKey(t *testing.T) {
	key := bytes.Repeat([]byte{7}, 32)
	t.Setenv(contribLineTest.webhookEnv, "whsec_"+base64.StdEncoding.EncodeToString(key))
	type got struct {
		body []byte
		h    http.Header
	}
	ch := make(chan got, 4)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		ch <- got{b, r.Header.Clone()}
		_, _ = w.Write([]byte(`{"accepted":true}`))
	}))
	defer srv.Close()
	line := contribLineTest
	line.callbackURL = srv.URL + "/internal/contrib/status"
	store := newContribJobStore(line, filepath.Join(t.TempDir(), line.jobsFile))
	env := &contribTestEnv{line: line, files: map[string][]byte{}}
	if _, _, err := store.submit(env.sub(t, 1, "")); err != nil {
		t.Fatal(err)
	}
	store.Callbacks.Drain(context.Background())
	var g got
	select {
	case g = <-ch:
	default:
		t.Fatal("没推")
	}
	var s contribState
	dec := json.NewDecoder(bytes.NewReader(g.body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&s); err != nil || s.DraftID != "d_test" || s.Seq != 1 || s.Status != "pending" || s.Version != 1 {
		t.Fatalf("请求体 %s（%v）", g.body, err)
	}
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(g.h.Get("webhook-id") + "." + g.h.Get("webhook-timestamp") + "."))
	mac.Write(g.body)
	if want := "v1," + base64.StdEncoding.EncodeToString(mac.Sum(nil)); g.h.Get("webhook-signature") != want {
		t.Fatalf("签名 %s，应为 %s", g.h.Get("webhook-signature"), want)
	}
	job, _ := store.byDraft("d_test")
	if job.StatusCallback.DeliveredSeq != 1 {
		t.Fatalf("送达没记账：%+v", job.StatusCallback)
	}
}

func TestContribWebhookKeyFormat(t *testing.T) {
	for v, ok := range map[string]bool{
		"":               false,
		"plain-secret":   false,
		"whsec_c2hvcnQ=": false, // 不到 24 字节
		"whsec_" + base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{1}, 24)): true,
	} {
		t.Setenv(contribLineTest.webhookEnv, v)
		if _, err := contribLineTest.webhookKey(); (err == nil) != ok {
			t.Errorf("%q：%v", v, err)
		}
	}
}

// 投稿栏目：五个子类型都有、编号对、两个站共用一张表、不放独家专栏、对不上报错。
func TestContribCategoryIDs(t *testing.T) {
	want := map[string][]int64{
		"industry_trend": {55, 93},
		"exclusive":      {55, 92},
		"hot_take":       {53, 74},
		"deep_dive":      {53, 74},
		"other":          {53, 74},
	}
	if len(contribSubtypes) != len(want) {
		t.Fatalf("子类型数量对不上：表里 %d，应为 %d", len(contribSubtypes), len(want))
	}
	for sub, ids := range want {
		primary, got, err := contribCategoryIDsFor(sub)
		if err != nil || primary != ids[0] || fmt.Sprint(got) != fmt.Sprint(ids) {
			t.Fatalf("%q：%d %v %v，应为 %v", sub, primary, got, err, ids)
		}
		for _, id := range got {
			if id == 52 {
				t.Fatalf("不能放独家专栏：%q", sub)
			}
		}
	}
	for _, sub := range []string{"", "nope"} {
		if _, _, err := contribCategoryIDsFor(sub); err == nil {
			t.Fatalf("子类型 %q 必须报错，不能退回转载", sub)
		}
	}
}

// 没填摘要时自动摘要只取正文的字，图片、视频下面的说明不进去；客户自己填的摘要照旧；缺稿判断和送审全文仍含说明。
func TestContribSummarySkipsCaptions(t *testing.T) {
	raw := `{"title":"t","subtype":"other","summary":"%s","sourceName":"","author":"","coverImageId":"img_cover01","blocks":[` +
		`{"k":"img","src":"contrib-image:img_body01"},{"k":"cap","text":"图片来源：某某摄影"},` +
		`{"k":"txt","runs":[{"type":"txt","text":"正文第一段"}]},` +
		`{"k":"video","src":"contrib-video:vid_clip01"},{"k":"cap","text":"视频来源：某某频道"},` +
		`{"k":"txt","runs":[{"type":"txt","text":"正文第二段"}]}]}`
	parse := func(summary string) contribContent {
		c, err := parseContribContent(json.RawMessage(fmt.Sprintf(raw, summary)), contribRefStored)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	auto := contribSummary(contribJob{Content: parse("")})
	if auto != "正文第一段 正文第二段" {
		t.Fatalf("自动摘要 %q，应只有正文的字", auto)
	}
	if got := contribSummary(contribJob{Content: parse("客户写的摘要")}); got != "客户写的摘要" {
		t.Fatalf("客户填了摘要应原样用，得到 %q", got)
	}
	if pt := parse("").plainText(); !strings.Contains(pt, "图片来源：某某摄影") {
		t.Fatalf("送审全文不该丢说明：%q", pt)
	}
}
