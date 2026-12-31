package main

// 投稿视频转存（框架方案 §视频，2026-12-03）：人点通过以后，和图一样「取、对指纹、传、读回再对、才换地址」，
// 只是视频大（foodtalks.cn 现有视频最大 132 兆），全程走临时文件、不进内存：
//
//	从投稿系统的审稿地址流式取到临时文件，边取边算 sha256 → 大小、指纹和交稿时登记的一样才往下走
//	→ 找上传服务要一个预签名直传地址（和图同一个图床桶，wechat-layout/ 下）→ 把文件 PUT 上去
//	→ 从公开地址流式读回、再算一遍指纹 → 对上才把正文里的视频换成图床地址。
//
// 读者看视频的流量记在图床账上。

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/outbound"
)

const (
	contribImageMaxBytes = 12 << 20  // 投稿系统正文图 10 兆、封面 2 兆以内
	contribVideoMaxBytes = 200 << 20 // 一段视频最大 200 兆（现有最大 132 兆）
	// contribVideoStepBudget 每段视频取、传、读回三趟留的时间，公开这一步的总时限按视频数加。
	contribVideoStepBudget = 15 * time.Minute
)

// contribVideoClient 取审稿地址、PUT、读回都用它：不跟跳转，总时长交给 ctx。
var contribVideoClient = &http.Client{
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// contribVideoMirror 视频转存；client 可换，测试用它把请求接到本机假服务。
type contribVideoMirror struct {
	client *http.Client
}

// 浏览器 video 标签都认的两种；别的格式要人看。
var contribVideoExt = map[string]string{"video/mp4": ".mp4", "video/webm": ".webm"}

// mirror 转存一段视频，返回读回核对过的公开地址。name 不带扩展名，按视频内容补。
func (m contribVideoMirror) mirror(ctx context.Context, name string, v contribVideo) (string, error) {
	tmp, err := os.CreateTemp("", "contrib-video-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()

	size, sum, head, err := m.download(ctx, v.URL, tmp)
	if err != nil {
		return "", fmt.Errorf("取视频：%w", err)
	}
	if size != v.Size || sum != v.SHA256 {
		return "", fmt.Errorf("%w：视频取回来的和交稿时记的不一样（%d 字节 sha256 %s，应为 %d 字节 %s）",
			errContribNeedsPerson, size, sum[:12], v.Size, v.SHA256[:12])
	}
	mime := http.DetectContentType(head)
	ext := contribVideoExt[mime]
	if ext == "" {
		return "", fmt.Errorf("%w：视频不是 mp4、webm（%s）", errContribNeedsPerson, mime)
	}
	putURL, publicURL, err := ossPresignPut(ctx, name+ext, mime)
	if err != nil {
		return "", fmt.Errorf("要直传地址：%w", err)
	}
	stored := outbound.PublicMediaURL(publicURL)
	if stored == "" {
		return "", fmt.Errorf("图床回的公开地址不对：%s", publicURL)
	}
	if _, err := tmp.Seek(0, io.SeekStart); err != nil {
		return "", err
	}
	if err := m.put(ctx, putURL, mime, tmp, size); err != nil {
		return "", fmt.Errorf("传视频：%w", err)
	}
	backSize, backSum, _, err := m.download(ctx, stored, io.Discard)
	if err != nil {
		return "", fmt.Errorf("读回视频：%w", err)
	}
	if backSize != v.Size || backSum != v.SHA256 {
		return "", fmt.Errorf("%w：视频传上图床后读回来不是同一段（%s）", errContribNeedsPerson, stored)
	}
	return stored, nil
}

// download 流式取一段视频写进 dst，返回大小、sha256 和开头一段（认格式用）；超过 200 兆就停。
func (m contribVideoMirror) download(ctx context.Context, rawURL string, dst io.Writer) (int64, string, []byte, error) {
	u, err := url.Parse(rawURL)
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return 0, "", nil, errors.New("视频地址不对")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return 0, "", nil, err
	}
	req.Header.Set("User-Agent", "FBIF-layout-contrib/1")
	resp, err := m.client.Do(req)
	if err != nil {
		return 0, "", nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return 0, "", nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	h := sha256.New()
	head := &headBuffer{max: 512}
	n, err := io.Copy(io.MultiWriter(dst, h, head), io.LimitReader(resp.Body, contribVideoMaxBytes+1))
	if err != nil {
		return 0, "", nil, err
	}
	if n > contribVideoMaxBytes {
		return 0, "", nil, errors.New("视频超过 200 兆")
	}
	return n, hex.EncodeToString(h.Sum(nil)), head.buf, nil
}

func (m contribVideoMirror) put(ctx context.Context, putURL, mime string, body io.Reader, size int64) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, putURL, body)
	if err != nil {
		return err
	}
	req.ContentLength = size
	req.Header.Set("Content-Type", mime) // 预签名时签进去的类型，必须一字不差
	resp, err := m.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<10))
		return fmt.Errorf("HTTP %d %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	return nil
}

// headBuffer 只留写进来的开头 max 个字节。
type headBuffer struct {
	buf []byte
	max int
}

func (b *headBuffer) Write(p []byte) (int, error) {
	if room := b.max - len(b.buf); room > 0 {
		b.buf = append(b.buf, p[:min(room, len(p))]...)
	}
	return len(p), nil
}

// ossPresignPut 找上传服务（WECHAT_UPLOAD_ENDPOINT 那台，/api/oss-presign）要一个直传地址：
// 文件放图床桶的 wechat-layout/<key>，地址 5 分钟内开始传有效，Content-Type 签在里面。
func ossPresignPut(ctx context.Context, key, contentType string) (putURL, publicURL string, err error) {
	endpoint := wechatUploadEndpoint()
	if endpoint == "" {
		return "", "", errors.New("WECHAT_UPLOAD_ENDPOINT 未配置：视频转存不可用")
	}
	body, _ := json.Marshal(map[string]any{"items": []map[string]string{{"key": key, "content_type": contentType}}})
	req, err := newUploadProxyRequest(ctx, endpoint, "/api/oss-presign", "application/json", body)
	if err != nil {
		return "", "", err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", "", fmt.Errorf("上传服务不可达：%w", err)
	}
	defer resp.Body.Close()
	raw, err := outbound.ReadBounded(resp.Body, 1<<20)
	if err != nil {
		return "", "", err
	}
	var out struct {
		Results []struct {
			PutURL    string `json:"put_url"`
			PublicURL string `json:"public_url"`
		} `json:"results"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(raw, &out); err != nil || resp.StatusCode != http.StatusOK {
		return "", "", fmt.Errorf("上传服务回 HTTP %d %s", resp.StatusCode, out.Error)
	}
	if len(out.Results) != 1 || out.Results[0].PutURL == "" || out.Results[0].PublicURL == "" {
		return "", "", errors.New("上传服务没回直传地址")
	}
	return out.Results[0].PutURL, out.Results[0].PublicURL, nil
}

// mirrorImage 从投稿系统取这张图，sha256 对上才传图床，传完读回来再对一次。
func (p *contribPipeline) mirrorImage(ctx context.Context, draftID, id string, img contribImage) (string, error) {
	data, err := p.fetchImage(ctx, img.URL)
	if err != nil {
		return "", fmt.Errorf("取图 %s：%w", id, err)
	}
	if got := sha256Hex(data); got != img.SHA256 {
		return "", fmt.Errorf("%w：图 %s 取回来的和交稿时记的不一样（sha256 %s，应为 %s）", errContribNeedsPerson, id, got[:12], img.SHA256[:12])
	}
	mime := http.DetectContentType(data)
	ext := map[string]string{"image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif"}[mime]
	if ext == "" {
		return "", fmt.Errorf("%w：图 %s 不是 jpg、png、gif（%s）", errContribNeedsPerson, id, mime)
	}
	stored, err := p.storeImage(ctx, "contrib-"+draftID+"-"+id+ext, mime, data)
	if err != nil {
		return "", fmt.Errorf("传图 %s：%w", id, err)
	}
	back, err := p.fetchImage(ctx, stored)
	if err != nil {
		return "", fmt.Errorf("读回图 %s：%w", id, err)
	}
	if sha256Hex(back) != img.SHA256 {
		return "", fmt.Errorf("%w：图 %s 传上图床后读回来不是同一张（%s）", errContribNeedsPerson, id, stored)
	}
	return stored, nil
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

var contribImageClient = &http.Client{
	Timeout:       60 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func fetchContribImage(ctx context.Context, rawURL string) ([]byte, error) {
	u, err := url.Parse(rawURL)
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return nil, errors.New("图片地址不对")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "FBIF-layout-contrib/1")
	resp, err := contribImageClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	data, err := outbound.ReadBounded(resp.Body, contribImageMaxBytes)
	if err != nil {
		return nil, err
	}
	return data, nil
}

func storeContribImage(ctx context.Context, name, mime string, data []byte) (string, error) {
	results, err := ossUploadByBase64Images(ctx, map[string]string{name: "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data)})
	if err != nil {
		return "", err
	}
	stored := outbound.PublicMediaURL(strings.TrimSpace(results[name]))
	if stored == "" {
		return "", errors.New("图床没回地址")
	}
	return stored, nil
}
