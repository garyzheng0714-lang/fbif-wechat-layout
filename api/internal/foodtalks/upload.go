package foodtalks

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/outbound"
)

const (
	// AliyunSignPath FoodTalks 后台图床直传签名接口（2026-12-24 正式站实测确认）。
	AliyunSignPath = "/basic/aliyun/sign"

	// DefaultUploadHost / DefaultFileHost 正式站实测返回的图床上传域与访问域。
	DefaultUploadHost = "https://fb-prod.oss-cn-shanghai.aliyuncs.com"
	DefaultFileHost   = "https://static.foodtalks.cn"

	// MaxNewsImageBytes 单张新闻图片转存上限（20 MB）。
	MaxNewsImageBytes = 20 << 20

	uploadResponseMaxBytes = 64 << 10
	uploadHTTPTimeout      = 30 * time.Second
)

var (
	trustedUploadHosts = map[string]bool{
		"fb-prod.oss-cn-shanghai.aliyuncs.com": true,
	}
	trustedFileHosts = map[string]bool{
		"static.foodtalks.cn": true,
	}
)

var defaultUploadClient = func() *http.Client {
	cli := outbound.NewClient(uploadHTTPTimeout, validateUploadURL)
	cli.CheckRedirect = rejectUploadRedirect
	return cli
}()

func rejectUploadRedirect(*http.Request, []*http.Request) error {
	return errors.New("图床上传拒绝重定向")
}

// AliyunUploadSign FoodTalks 后台返回的阿里云 OSS 表单直传签名（正式站有效期约 30 秒）。
// 敏感字段严禁进入日志或诊断输出。
type AliyunUploadSign struct {
	UploadHost  string    `json:"uploadHost"`
	FileHost    string    `json:"fileHost"`
	Signature   string    `json:"signature"`
	Policy      string    `json:"policy"`
	AccessKeyID string    `json:"accessKeyId"`
	Expire      string    `json:"expire,omitempty"`
	ExpiresAt   time.Time `json:"-"`
}

func (AliyunUploadSign) String() string     { return "FoodTalks 图床上传签名" }
func (s AliyunUploadSign) GoString() string { return s.String() }

// NeedsRefresh 判断短期签名是否已缺失或剩余有效期不足 margin；
// 若测试桩未提供 expire/policy 过期时间（ExpiresAt 为零值），视为未过期以保持测试兼容。
func (s AliyunUploadSign) NeedsRefresh(now time.Time, margin time.Duration) bool {
	if strings.TrimSpace(s.Signature) == "" || strings.TrimSpace(s.Policy) == "" || strings.TrimSpace(s.AccessKeyID) == "" {
		return true
	}
	if s.ExpiresAt.IsZero() {
		return false
	}
	if margin < 0 {
		margin = 0
	}
	return !s.ExpiresAt.After(now.Add(margin))
}

func parseSignExpiry(expireRaw, policyRaw string) time.Time {
	var earliest time.Time
	consider := func(t time.Time) {
		if t.IsZero() {
			return
		}
		if earliest.IsZero() || t.Before(earliest) {
			earliest = t
		}
	}
	if s := strings.TrimSpace(expireRaw); s != "" {
		if secs, err := strconv.ParseInt(s, 10, 64); err == nil && secs > 0 {
			consider(time.Unix(secs, 0).UTC())
		}
	}
	if p := strings.TrimSpace(policyRaw); p != "" {
		decoded, err := base64.StdEncoding.DecodeString(p)
		if err != nil {
			decoded, err = base64.RawStdEncoding.DecodeString(p)
		}
		if err == nil {
			var doc struct {
				Expiration string `json:"expiration"`
			}
			if json.Unmarshal(decoded, &doc) == nil && strings.TrimSpace(doc.Expiration) != "" {
				if t, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(doc.Expiration)); err == nil {
					consider(t.UTC())
				} else if t, err := time.Parse(time.RFC3339, strings.TrimSpace(doc.Expiration)); err == nil {
					consider(t.UTC())
				}
			}
		}
	}
	return earliest
}

func validateTrustedHTTPSHost(raw string, allow map[string]bool, what string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", fmt.Errorf("FoodTalks %s格式非法", what)
	}
	if err := validateHTTPSOriginURL(u, allow, what); err != nil {
		return "", err
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	return "https://" + host, nil
}

func validateHTTPSOriginURL(u *url.URL, allow map[string]bool, what string) error {
	if u == nil || !strings.EqualFold(u.Scheme, "https") || u.Hostname() == "" || u.Opaque != "" {
		return fmt.Errorf("FoodTalks %s必须为 HTTPS 绝对地址", what)
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return fmt.Errorf("FoodTalks %s不能携带凭据或附加参数", what)
	}
	if port := u.Port(); port != "" && port != "443" {
		return fmt.Errorf("FoodTalks %s端口不在允许范围", what)
	}
	if u.Path != "" && u.Path != "/" {
		return fmt.Errorf("FoodTalks %s不能包含额外路径", what)
	}
	if err := outbound.PublicWebURLPolicy(u); err != nil {
		return fmt.Errorf("FoodTalks %s不是合法公网地址", what)
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if !allow[host] {
		return fmt.Errorf("FoodTalks %s不在允许域名内", what)
	}
	return nil
}

func validateUploadURL(u *url.URL) error {
	return validateHTTPSOriginURL(u, trustedUploadHosts, "图床上传地址")
}

// ValidateUploadHost 核验并规范化图床上传域（只放行已确认的可信 HTTPS 域，不含额外路径）。
func ValidateUploadHost(raw string) (string, error) {
	return validateTrustedHTTPSHost(raw, trustedUploadHosts, "图床上传地址")
}

// ValidateFileHost 核验并规范化图床访问域（只放行已确认的可信 HTTPS 域，不含额外路径）。
func ValidateFileHost(raw string) (string, error) {
	return validateTrustedHTTPSHost(raw, trustedFileHosts, "图床访问地址")
}

func isMediaURLOnOrigin(rawURL, origin string) bool {
	wantURL, err := url.Parse(origin)
	if err != nil {
		return false
	}
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || !strings.EqualFold(u.Scheme, "https") || u.User != nil || u.Opaque != "" {
		return false
	}
	if port := u.Port(); port != "" && port != "443" {
		return false
	}
	if err := outbound.PublicWebURLPolicy(u); err != nil {
		return false
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	wantHost := strings.ToLower(strings.TrimSuffix(wantURL.Hostname(), "."))
	return host == wantHost && strings.TrimSpace(u.Path) != "" && u.Path != "/"
}

// IsTargetMediaURL 判断图片地址是否已是 FoodTalks 后台认可的目标图床直链：
// 既包含 fileHost（如 static.foodtalks.cn），也包含 uploadHost（如 fb-prod.oss-cn-shanghai.aliyuncs.com）。
func IsTargetMediaURL(rawURL, fileHost, uploadHost string) bool {
	if fileOrigin, err := ValidateFileHost(fileHost); err == nil && isMediaURLOnOrigin(rawURL, fileOrigin) {
		return true
	}
	if uploadOrigin, err := ValidateUploadHost(uploadHost); err == nil && isMediaURLOnOrigin(rawURL, uploadOrigin) {
		return true
	}
	return false
}

// DetectNewsImageFormat 根据实际字节魔数识别图片真实格式，不轻信 URL 后缀或远端 Content-Type。
func DetectNewsImageFormat(data []byte) (ext, mimeType string, err error) {
	if len(data) == 0 {
		return "", "", errors.New("图片内容为空")
	}
	if int64(len(data)) > MaxNewsImageBytes {
		return "", "", fmt.Errorf("图片超过 %dMB 大小限制", MaxNewsImageBytes>>20)
	}
	switch {
	case len(data) >= 3 && data[0] == 0xff && data[1] == 0xd8 && data[2] == 0xff:
		return "jpg", "image/jpeg", nil
	case len(data) >= 8 && bytes.Equal(data[:8], []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}):
		return "png", "image/png", nil
	case len(data) >= 6 && (string(data[:6]) == "GIF87a" || string(data[:6]) == "GIF89a"):
		return "gif", "image/gif", nil
	case len(data) >= 12 && string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP":
		return "webp", "image/webp", nil
	default:
		return "", "", errors.New("不支持的图片格式，仅支持 JPG、PNG、GIF、WebP")
	}
}

// GetAliyunUploadSign 使用当前站点客户端鉴权获取 FoodTalks 图床直传签名。
// 保留原鉴权异常分类（401 / JSON 403 → ErrUnauthorized，HTML 403 → ErrGatewayBlocked），
// 其余非 200 或解析失败均局部脱敏，绝不把原始响应片段或签名秘钥写入错误与日志。
func (c *Client) GetAliyunUploadSign(ctx context.Context) (AliyunUploadSign, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+AliyunSignPath, nil)
	if err != nil {
		return AliyunUploadSign{}, errors.New("构造 FoodTalks 图床上传签名请求失败")
	}
	c.applyHeaders(req)
	resp, err := c.do(req)
	if err != nil {
		return AliyunUploadSign{}, errors.New("FoodTalks 图床上传签名接口不可达或超时")
	}
	defer resp.Body.Close()
	respBody, err := outbound.ReadBounded(resp.Body, uploadResponseMaxBytes)
	if err != nil {
		return AliyunUploadSign{}, errors.New("读取 FoodTalks 图床上传签名响应失败")
	}
	if resp.StatusCode != http.StatusOK {
		switch {
		case resp.StatusCode == http.StatusUnauthorized:
			c.auth.Record(false)
			return AliyunUploadSign{}, fmt.Errorf("%w（HTTP 401）", ErrUnauthorized)
		case resp.StatusCode == http.StatusForbidden && json.Valid(respBody):
			c.auth.Record(false)
			return AliyunUploadSign{}, fmt.Errorf("%w（HTTP 403）", ErrUnauthorized)
		case resp.StatusCode == http.StatusForbidden:
			return AliyunUploadSign{}, fmt.Errorf("%w（HTTP 403）", ErrGatewayBlocked)
		default:
			return AliyunUploadSign{}, fmt.Errorf("FoodTalks 图床上传签名接口异常（HTTP %d）", resp.StatusCode)
		}
	}
	var env struct {
		Code int             `json:"code"`
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(respBody, &env); err != nil {
		return AliyunUploadSign{}, errors.New("FoodTalks 图床上传签名响应格式异常")
	}
	if env.Code != 0 {
		return AliyunUploadSign{}, fmt.Errorf("FoodTalks 图床上传签名获取失败（code=%d）", env.Code)
	}
	if len(env.Data) == 0 {
		return AliyunUploadSign{}, errors.New("FoodTalks 图床上传签名响应缺 data")
	}
	var sign AliyunUploadSign
	if err := json.Unmarshal(env.Data, &sign); err != nil {
		return AliyunUploadSign{}, errors.New("FoodTalks 图床上传签名响应格式异常")
	}
	return normalizeAndValidateSign(sign)
}

func normalizeAndValidateSign(sign AliyunUploadSign) (AliyunUploadSign, error) {
	uploadHost, err := ValidateUploadHost(sign.UploadHost)
	if err != nil {
		return AliyunUploadSign{}, err
	}
	fileHost, err := ValidateFileHost(sign.FileHost)
	if err != nil {
		return AliyunUploadSign{}, err
	}
	sign.UploadHost = uploadHost
	sign.FileHost = fileHost
	sign.Signature = strings.TrimSpace(sign.Signature)
	sign.Policy = strings.TrimSpace(sign.Policy)
	sign.AccessKeyID = strings.TrimSpace(sign.AccessKeyID)
	sign.Expire = strings.TrimSpace(sign.Expire)
	if sign.Signature == "" || sign.Policy == "" || sign.AccessKeyID == "" {
		return AliyunUploadSign{}, errors.New("FoodTalks 图床上传签名缺少必要字段")
	}
	if sign.ExpiresAt.IsZero() {
		sign.ExpiresAt = parseSignExpiry(sign.Expire, sign.Policy)
	}
	return sign, nil
}

// UploadNewsImage 按 FoodTalks 后台直传格式将图片字节上传至已校验的 HTTPS uploadHost，
// 不向图床转发站点鉴权头；成功后返回 fileHost + "/" + key。
func (c *Client) UploadNewsImage(ctx context.Context, sign AliyunUploadSign, data []byte) (string, error) {
	sign, err := normalizeAndValidateSign(sign)
	if err != nil {
		return "", err
	}
	ext, mimeType, err := DetectNewsImageFormat(data)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(data)
	filename := fmt.Sprintf("%x.%s", sum[:18], ext)
	key := "image/news/" + filename

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	fields := [][2]string{
		{"key", key},
		{"signature", sign.Signature},
		{"policy", sign.Policy},
		{"OSSAccessKeyId", sign.AccessKeyID},
		{"success_action_status", "200"},
	}
	for _, kv := range fields {
		if err := writer.WriteField(kv[0], kv[1]); err != nil {
			return "", fmt.Errorf("构造图床上传表单失败: %w", err)
		}
	}
	fileHeader := make(textproto.MIMEHeader)
	fileHeader.Set("Content-Disposition", fmt.Sprintf(`form-data; name="file"; filename="%s"`, filename))
	fileHeader.Set("Content-Type", mimeType)
	part, err := writer.CreatePart(fileHeader)
	if err != nil {
		return "", fmt.Errorf("构造图床上传文件段失败: %w", err)
	}
	if _, err := part.Write(data); err != nil {
		return "", fmt.Errorf("写入图床上传文件失败: %w", err)
	}
	if err := writer.Close(); err != nil {
		return "", fmt.Errorf("封装图床上传表单失败: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, sign.UploadHost, &body)
	if err != nil {
		return "", errors.New("构造图床上传请求失败")
	}
	req.Header.Set("Content-Type", writer.FormDataContentType())
	// 严禁向 OSS 图床转发站点 Authorization / Origin / Referer / Cookie。
	req.Header.Set("User-Agent", "")

	client := c.uploadHTTPClient()
	resp, err := client.Do(req)
	if err != nil {
		return "", errors.New("上传图片到 FoodTalks 图床失败：图床不可达或请求超时")
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, uploadResponseMaxBytes))
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("上传图片到 FoodTalks 图床失败（HTTP %d）", resp.StatusCode)
	}
	return sign.FileHost + "/" + key, nil
}

func (c *Client) uploadHTTPClient() *http.Client {
	if c != nil && c.UploadClient != nil {
		cloned := *c.UploadClient
		cloned.CheckRedirect = rejectUploadRedirect
		if cloned.Timeout <= 0 {
			cloned.Timeout = uploadHTTPTimeout
		}
		return &cloned
	}
	return defaultUploadClient
}
