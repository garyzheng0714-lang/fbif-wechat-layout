package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"

	"fbif-wechat-layout/api/internal/feishu"
)

// 中台只配一条子表链接。只取表的坐标，凭证和请求始终交给统一的飞书客户端。
type reviewTableClient struct {
	client *feishu.Client
	path   string
	// 仅同步协程使用。已见过的行突然查不到时，等索引恢复，不能再创建一条。
	known map[string]string
}

var reviewTableID = regexp.MustCompile(`^[a-zA-Z0-9]+$`)

func newReviewTableClient(raw string, client *feishu.Client) (*reviewTableClient, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || !strings.HasSuffix(u.Hostname(), ".feishu.cn") || u.User != nil || u.Port() != "" {
		return nil, errors.New("审核记录表地址无效")
	}
	base, ok := strings.CutPrefix(u.Path, "/base/")
	table := u.Query().Get("table")
	if !ok || !reviewTableID.MatchString(base) || !strings.HasPrefix(table, "tbl") || !reviewTableID.MatchString(table) {
		return nil, errors.New("审核记录表缺少有效的多维表格或子表编号")
	}
	return &reviewTableClient{client: client, path: "/open-apis/bitable/v1/apps/" + base + "/tables/" + table + "/records", known: make(map[string]string)}, nil
}

func (c *reviewTableClient) request(ctx context.Context, method, suffix string, query url.Values, body, result any) error {
	data, err := json.Marshal(body)
	if err != nil {
		return err
	}
	err = c.client.Do(ctx, feishu.Call{Method: method, Path: c.path + suffix, Query: query, Body: data, Words: feishu.OpWords("审核记录"), Limit: 4 << 20}, result)
	if err == nil {
		return nil
	}
	// 底层错误可能包含表格链接、编辑原话或响应正文。
	var apiErr *feishu.APIError
	if errors.As(err, &apiErr) {
		return fmt.Errorf("飞书审核记录接口返回错误 %d", apiErr.Code)
	}
	return errors.New("飞书审核记录请求失败，稍后重新核对")
}

type reviewTableRecord struct {
	ID        string         `json:"record_id"`
	Fields    map[string]any `json:"fields"`
	duplicate bool
}

// 只查这批稿子。飞书搜索返回的文本是片段数组，单选是字符串，链接还有一个只读的 type。
func reviewCell(v any) any {
	switch x := v.(type) {
	case []any:
		var b strings.Builder
		for _, part := range x {
			m, _ := part.(map[string]any)
			text, _ := m["text"].(string)
			b.WriteString(text)
		}
		return b.String()
	case map[string]any:
		text, _ := x["text"].(string)
		link, _ := x["link"].(string)
		return tableLink{text, link}
	case float64:
		return int64(x)
	}
	return v
}

func (c *reviewTableClient) search(ctx context.Context, keys []string) (map[string]reviewTableRecord, error) {
	conditions := make([]map[string]any, 0, len(keys))
	for _, key := range keys {
		conditions = append(conditions, map[string]any{"field_name": "审核编号", "operator": "is", "value": []string{key}})
	}
	body := map[string]any{
		"field_names": []string{"审核编号", "标题", "类型", "来源", "送审时间", "结果", "理由", "发布稿"},
		"filter":      map[string]any{"conjunction": "or", "conditions": conditions},
	}
	rows := make(map[string]reviewTableRecord, len(keys))
	query := url.Values{"page_size": {"100"}}
	seen := map[string]bool{}
	total, read := -1, 0
	for {
		var page struct {
			Items []reviewTableRecord `json:"items"`
			Total *int                `json:"total"`
			More  *bool               `json:"has_more"`
			Next  string              `json:"page_token"`
		}
		if err := c.request(ctx, http.MethodPost, "/search", query, body, &page); err != nil {
			return nil, err
		}
		if page.Total == nil || page.More == nil || *page.Total < 0 || (total >= 0 && total != *page.Total) {
			return nil, errors.New("审核记录总数不确定")
		}
		total = *page.Total
		read += len(page.Items)
		for _, record := range page.Items {
			for k, v := range record.Fields {
				record.Fields[k] = reviewCell(v)
			}
			key, _ := record.Fields["审核编号"].(string)
			if !slices.Contains(keys, key) || record.ID == "" {
				return nil, errors.New("审核编号不符或缺少记录编号")
			}
			record.duplicate = rows[key].ID != ""
			rows[key] = record
		}
		if !*page.More {
			if read != total {
				return nil, errors.New("审核记录读取不完整")
			}
			return rows, nil
		}
		if page.Next == "" || seen[page.Next] || len(page.Items) == 0 || read >= total {
			return nil, errors.New("审核记录分页不完整")
		}
		seen[page.Next] = true
		query.Set("page_token", page.Next)
	}
}

// 每次写前重查。请求送达但回包丢失时，下一轮能认回原行；即使读回有延迟，同稿也用相同的创建标识。
func (c *reviewTableClient) save(ctx context.Context, row reviewTableRow, existing reviewTableRecord) (bool, error) {
	if existing.duplicate {
		return false, fmt.Errorf("%s 出现多个审核记录，已跳过该稿", row.key)
	}
	if id := c.known[row.key]; id != "" && id != existing.ID {
		return false, fmt.Errorf("%s 未找到原审核记录，稍后重新核对", row.key)
	}
	fields, err := row.fields()
	if err != nil {
		return false, err
	}
	method, path := http.MethodPost, ""
	query := url.Values{}
	if existing.ID != "" {
		c.known[row.key] = existing.ID
		method, path = http.MethodPut, "/"+url.PathEscape(existing.ID)
		for k, v := range fields {
			old := existing.Fields[k]
			if old == v || old == nil && v == "" {
				delete(fields, k)
			}
		}
		// 手工补写的理由保留原话。若之后在卡片上作了新决定，两个来源都留下。
		if old, _ := existing.Fields["理由"].(string); !emptyReviewReason(old) {
			if existing.Fields["结果"] != row.result && !emptyReviewReason(row.reason) && !strings.Contains(old, row.reason) {
				fields["理由"] = old + "\n" + row.result + " · " + row.reason
			} else {
				delete(fields, "理由")
			}
		}
		if len(fields) == 0 {
			return false, nil
		}
	} else {
		sum := sha256.Sum256([]byte(c.path + "/" + row.key))
		sum[6] = (sum[6] & 0x0f) | 0x40
		sum[8] = (sum[8] & 0x3f) | 0x80
		query.Set("client_token", fmt.Sprintf("%x-%x-%x-%x-%x", sum[:4], sum[4:6], sum[6:8], sum[8:10], sum[10:16]))
		for k, v := range fields {
			if v == nil || v == "" {
				delete(fields, k)
			}
		}
	}
	var reply struct {
		Record reviewTableRecord `json:"record"`
	}
	if err := c.request(ctx, method, path, query, map[string]any{"fields": fields}, &reply); err != nil {
		return false, err
	}
	if reply.Record.ID == "" || existing.ID != "" && reply.Record.ID != existing.ID {
		return false, errors.New("审核记录写入未确认")
	}
	c.known[row.key] = reply.Record.ID
	// 新建重试可能拿到第一次请求的回包。若期间已作了新决定，再核对原行。
	if result, ok := reply.Record.Fields["结果"].(string); ok && result != row.result {
		return false, errors.New("飞书返回的审核结果仍是旧值")
	}
	return true, nil
}

func emptyReviewReason(s string) bool {
	return s == "" || s == approvedWithoutNote || s == manualWithoutNote || s == notRecorded
}
