package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime/multipart"
	"net/http"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/doccache"
	"fbif-wechat-layout/api/internal/outbound"
)

var ole2Magic = []byte{0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1}

const maxDocUploadBytes = 50 << 20 // 50 MB cap for /api/doc-to-docx

// handleDocToDocx accepts a multipart upload with field "file" containing an
// OLE2 (.doc) binary and returns real .docx bytes. Tries the self-hosted
// LibreOffice service first (fast, unlimited, private); falls back to
// CloudConvert if that's not configured or fails (network/5xx).
//
// 谁能调由注册处的 expensiveRoute 把门。
func handleDocToDocx(w http.ResponseWriter, r *http.Request) {
	// Hard cap the request body before ParseMultipartForm so Go doesn't
	// spill arbitrarily large uploads to temp files.
	r.Body = http.MaxBytesReader(w, r.Body, maxDocUploadBytes)
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeError(w, 413, fmt.Sprintf("文件过大（最大 %d MB），请压缩后重试", maxDocUploadBytes>>20))
			return
		}
		log.Printf("doc-to-docx: parse multipart failed: %v", err)
		writeError(w, 400, "上传内容解析失败，请重试")
		return
	}
	upload, header, err := r.FormFile("file")
	if err != nil {
		writeError(w, 400, "file field required")
		return
	}
	defer upload.Close()

	data, err := io.ReadAll(upload)
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeError(w, 413, fmt.Sprintf("文件过大（最大 %d MB），请压缩后重试", maxDocUploadBytes>>20))
			return
		}
		log.Printf("doc-to-docx: read upload failed: %v", err)
		writeError(w, 400, "文件读取失败，请重试")
		return
	}
	if len(data) < 8 || !bytes.Equal(data[:8], ole2Magic) {
		writeError(w, 400, "文件不是有效的 Word .doc 格式，请用 Word 另存为 .docx 后重试")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 120*time.Second)
	defer cancel()

	var docx []byte
	var usedPath string
	loURL, loToken := libreOfficeAsIs()
	// Token is optional: when LibreOffice is reached via localhost (same-box
	// deploy), no auth layer is needed. A public URL still needs one.
	if loURL != "" {
		docx, err = convertViaLibreOffice(ctx, loURL, loToken, data, header.Filename)
		if err == nil {
			usedPath = "libreoffice"
		} else {
			log.Printf("libreoffice failed (%v), falling back to cloudconvert", err)
		}
	}
	if docx == nil {
		apiKey := cloudConvertAPIKey()
		if apiKey == "" {
			log.Printf("doc-to-docx: no converter available (LIBREOFFICE_URL/TOKEN and CLOUDCONVERT_API_KEY all unset)")
			writeError(w, 500, "文件转换服务暂不可用，请将文件另存为 .docx 后重新上传")
			return
		}
		if !validExpensiveCredential(r) {
			log.Printf("doc-to-docx: blocked anonymous CloudConvert fallback")
			writeError(w, http.StatusForbidden, "自动付费转换未授权，请将文件另存为 .docx 后重试")
			return
		}
		docx, err = cloudConvertDocToDocx(ctx, apiKey, data, header.Filename)
		if err != nil {
			log.Printf("cloudconvert error: %v", err)
			writeError(w, 502, "文件转换失败，请将文件另存为 .docx 后重新上传")
			return
		}
		usedPath = "cloudconvert"
	}

	// Strip embedded images out of the docx and replace them with URL refs
	// served from an in-memory cache. This shaves the client download from
	// ~14 MB to ~200 KB for the stub, lets the browser render text before
	// images finish transferring, and preserves image bytes verbatim.
	if stub, stripErr := doccache.StripImagesFromDocx(docx); stripErr == nil {
		docx = stub
	} else {
		log.Printf("strip images failed (%v), returning full docx", stripErr)
	}

	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
	w.Header().Set("Content-Disposition", `inline; filename="converted.docx"`)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Conversion-Path", usedPath)
	w.Write(docx)
}

// convertViaLibreOffice POSTs the .doc to the self-hosted unoserver HTTP API
// (reached via the nginx reverse proxy with Bearer auth) and returns .docx bytes.
func convertViaLibreOffice(ctx context.Context, baseURL, token string, docBytes []byte, filename string) ([]byte, error) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	if err := mw.WriteField("convert-to", "docx"); err != nil {
		return nil, err
	}
	safe := filename
	if safe == "" {
		safe = "input.doc"
	}
	fw, err := mw.CreateFormFile("file", safe)
	if err != nil {
		return nil, err
	}
	if _, err := fw.Write(docBytes); err != nil {
		return nil, err
	}
	if err := mw.Close(); err != nil {
		return nil, err
	}

	req, err := http.NewRequestWithContext(ctx, "POST", strings.TrimRight(baseURL, "/")+"/request", &buf)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", mw.FormDataContentType())
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}

	client := &http.Client{Timeout: 90 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("post: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		body, readErr := outbound.ReadBounded(resp.Body, 4<<10)
		if readErr != nil {
			return nil, fmt.Errorf("libreoffice status %d（响应读取失败或超过 4 KB）", resp.StatusCode)
		}
		return nil, fmt.Errorf("libreoffice status %d: %s", resp.StatusCode, string(body))
	}
	body, err := outbound.ReadBounded(resp.Body, 100<<20)
	if err != nil {
		return nil, fmt.Errorf("libreoffice 响应读取失败或超过 100 MB: %w", err)
	}
	return body, nil
}

// cloudConvertPollDelay 第 attempt 次问 CloudConvert 还没转完，隔多久再问：1、2、4、8 秒，之后每 8 秒。
// 转一份 .doc 通常几秒，用户开着页面在等，上限取 8 秒：比实际转完最多晚 8 秒拿到，120 秒里最多问十几次。
func cloudConvertPollDelay(attempt int) time.Duration {
	const first, most = time.Second, 8 * time.Second
	delay := first
	for i := 1; i < attempt && delay < most; i++ {
		delay *= 2
	}
	return min(delay, most)
}

// cloudConvertDocToDocx drives a CloudConvert job: create → upload → poll → download.
// Returns the converted .docx bytes.
func cloudConvertDocToDocx(ctx context.Context, apiKey string, docBytes []byte, filename string) ([]byte, error) {
	const base = "https://api.cloudconvert.com/v2"

	// 1) Create job
	jobBody := `{"tasks":{"import-1":{"operation":"import/upload"},"convert-1":{"operation":"convert","input":"import-1","input_format":"doc","output_format":"docx"},"export-1":{"operation":"export/url","input":"convert-1"}}}`
	req, _ := http.NewRequestWithContext(ctx, "POST", base+"/jobs", strings.NewReader(jobBody))
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("create job: %w", err)
	}
	body, err := outbound.ReadBounded(resp.Body, 1<<20)
	resp.Body.Close()
	if err != nil {
		return nil, fmt.Errorf("create job response: %w", err)
	}
	if resp.StatusCode >= 300 {
		return nil, fmt.Errorf("create job status %d: %s", resp.StatusCode, string(body))
	}

	var jobResp struct {
		Data struct {
			ID    string `json:"id"`
			Tasks []struct {
				Name      string `json:"name"`
				Operation string `json:"operation"`
				Status    string `json:"status"`
				Result    struct {
					Form *struct {
						URL        string            `json:"url"`
						Parameters map[string]string `json:"parameters"`
					} `json:"form"`
				} `json:"result"`
			} `json:"tasks"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &jobResp); err != nil {
		return nil, fmt.Errorf("decode job: %w", err)
	}
	jobID := jobResp.Data.ID
	var form *struct {
		URL        string            `json:"url"`
		Parameters map[string]string `json:"parameters"`
	}
	for _, t := range jobResp.Data.Tasks {
		if t.Operation == "import/upload" && t.Result.Form != nil {
			form = t.Result.Form
			break
		}
	}
	if form == nil {
		return nil, fmt.Errorf("no import/upload form in job response")
	}

	// 2) Upload file as multipart to CloudConvert's storage (order matters: file last)
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for k, v := range form.Parameters {
		if err := mw.WriteField(k, v); err != nil {
			return nil, fmt.Errorf("write field %s: %w", k, err)
		}
	}
	safeName := filename
	if safeName == "" {
		safeName = "input.doc"
	}
	fw, err := mw.CreateFormFile("file", safeName)
	if err != nil {
		return nil, fmt.Errorf("create form file: %w", err)
	}
	if _, err := fw.Write(docBytes); err != nil {
		return nil, fmt.Errorf("write file part: %w", err)
	}
	if err := mw.Close(); err != nil {
		return nil, fmt.Errorf("close multipart: %w", err)
	}

	upReq, _ := http.NewRequestWithContext(ctx, "POST", form.URL, &buf)
	upReq.Header.Set("Content-Type", mw.FormDataContentType())
	upResp, err := http.DefaultClient.Do(upReq)
	if err != nil {
		return nil, fmt.Errorf("upload: %w", err)
	}
	upBody, readErr := outbound.ReadBounded(upResp.Body, 1<<20)
	upResp.Body.Close()
	if readErr != nil {
		return nil, fmt.Errorf("upload response: %w", readErr)
	}
	if upResp.StatusCode >= 300 {
		return nil, fmt.Errorf("upload status %d: %s", upResp.StatusCode, string(upBody))
	}

	// 3) Poll job until finished, errored, or the request context expires.
	var exportURL string
pollLoop:
	for attempt := 1; ; attempt++ {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		default:
		}

		pollReq, _ := http.NewRequestWithContext(ctx, "GET", base+"/jobs/"+jobID, nil)
		pollReq.Header.Set("Authorization", "Bearer "+apiKey)
		pollResp, err := http.DefaultClient.Do(pollReq)
		if err != nil {
			return nil, fmt.Errorf("poll: %w", err)
		}
		pollBody, readErr := outbound.ReadBounded(pollResp.Body, 1<<20)
		pollResp.Body.Close()
		if readErr != nil {
			return nil, fmt.Errorf("poll response: %w", readErr)
		}
		if pollResp.StatusCode >= 300 {
			return nil, fmt.Errorf("poll status %d: %s", pollResp.StatusCode, string(pollBody))
		}

		var pr struct {
			Data struct {
				Status string `json:"status"`
				Tasks  []struct {
					Operation string `json:"operation"`
					Status    string `json:"status"`
					Message   string `json:"message"`
					Code      string `json:"code"`
					Result    struct {
						Files []struct {
							Filename string `json:"filename"`
							URL      string `json:"url"`
						} `json:"files"`
					} `json:"result"`
				} `json:"tasks"`
			} `json:"data"`
		}
		if err := json.Unmarshal(pollBody, &pr); err != nil {
			return nil, fmt.Errorf("decode poll: %w", err)
		}

		switch pr.Data.Status {
		case "finished":
			for _, t := range pr.Data.Tasks {
				if t.Operation == "export/url" && len(t.Result.Files) > 0 {
					exportURL = t.Result.Files[0].URL
					break
				}
			}
			if exportURL == "" {
				return nil, fmt.Errorf("job finished but no export URL")
			}
			break pollLoop
		case "error":
			msg := "job failed"
			for _, t := range pr.Data.Tasks {
				if t.Status == "error" && t.Message != "" {
					msg = t.Operation + ": " + t.Message
					break
				}
			}
			return nil, fmt.Errorf("%s", msg)
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(cloudConvertPollDelay(attempt)):
		}
	}
	if exportURL == "" {
		return nil, fmt.Errorf("timed out waiting for conversion")
	}

	// 4) Download converted .docx
	dlReq, _ := http.NewRequestWithContext(ctx, "GET", exportURL, nil)
	dlResp, err := http.DefaultClient.Do(dlReq)
	if err != nil {
		return nil, fmt.Errorf("download: %w", err)
	}
	defer dlResp.Body.Close()
	if dlResp.StatusCode >= 300 {
		return nil, fmt.Errorf("download status %d", dlResp.StatusCode)
	}
	body, err = outbound.ReadBounded(dlResp.Body, 100<<20)
	if err != nil {
		return nil, fmt.Errorf("download response: %w", err)
	}
	return body, nil
}
