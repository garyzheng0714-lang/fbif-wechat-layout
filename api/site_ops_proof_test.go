package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/feishucard"
)

// 序号和首尾标记共 9 个字符。中间放 191 个字时，每处引文正好 200 字。
func opsProofExamples(n int, evidence string) (publishJob, flashJob) {
	j := opsExampleReprint(publishStageAwaitingReview)
	f := opsExampleFlash(flashStageAwaitingReview)
	j.ProofreadReminder.Findings = nil
	f.Draft.Hints, f.Checks.Unsupported, f.Checks.Avoid = nil, nil, nil
	for i := 1; i <= n; i++ {
		quote := fmt.Sprintf("引文%03d/%s/结束", i, evidence)
		j.ProofreadReminder.Findings = append(j.ProofreadReminder.Findings, publishProofreadFinding{Wrong: "旧字", Correct: "新字", Evidence: quote})
		f.Draft.Hints = append(f.Draft.Hints, quote)
	}
	return j, f
}

// 独立模仿飞书两步序列化，既检查 content 字符串本身，也检查更新请求体。
func opsTestContent(t *testing.T, card map[string]any) string {
	t.Helper()
	raw := cardJSON(t, card)
	content, err := json.Marshal(raw)
	if err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(map[string]string{"content": raw})
	if err != nil {
		t.Fatal(err)
	}
	if len(body) > 28*1024+64 {
		t.Fatalf("更新请求体超限 %d 字节", len(body))
	}
	return string(content)
}

func TestOpsProofreadPanelsAndBytes(t *testing.T) {
	t.Setenv("AUTH_SESSION_SECRET", "ops-card-example-only")
	for _, tc := range []struct {
		n        int
		evidence string
		trim     bool
	}{
		{0, "", false}, {1, "原文", false}, {10, "原文", false}, {11, "原文", false},
		{202, strings.Repeat("文", 191), true},
		{202, strings.Repeat("&<>*_", 40), true},
		{202, strings.Repeat(`<>"\`, 48), true},
		{10, strings.Repeat("&", 5000), true},
	} {
		j, f := opsProofExamples(tc.n, tc.evidence)
		for kind, card := range map[string]map[string]any{
			"转载": buildReviewCardForCurrentState(j),
			"快讯": buildFlashCard(f, opsExampleNow(), f.siteName()),
			"修改": buildFlashEditCard(f, f.siteName()),
		} {
			t.Run(fmt.Sprintf("%s-%d-%d", kind, tc.n, len(tc.evidence)), func(t *testing.T) {
				raw := opsTestContent(t, card)
				if len(raw) > 24*1024 || feishucard.ElementCount(card) > feishucard.ElementLimit {
					t.Fatalf("卡片超限 %d", len(raw))
				}
				nodes := card["body"].(map[string]any)["elements"].([]any)
				if kind == "修改" {
					nodes = nodes[0].(map[string]any)["elements"].([]any)
				}
				first, tail := -1, -1
				visible, folded := 0, 0
				for i, node := range nodes {
					el := node.(map[string]any)
					if kind == "转载" && el["tag"] == "column_set" {
						cols, _ := el["columns"].([]any)
						if len(cols) == 1 {
							col := cols[0].(map[string]any)
							rows, _ := col["elements"].([]any)
							if len(rows) > 0 {
								head, _ := rows[0].(map[string]any)["content"].(string)
								if strings.Contains(head, "校对提示") {
									first = i
									if !strings.Contains(head, fmt.Sprintf("共 %d 处", tc.n)) {
										t.Error(head)
									}
									for _, row := range rows[1:] {
										if row.(map[string]any)["tag"] == "markdown" {
											visible++
										}
									}
								}
							}
						}
						continue
					}
					if el["tag"] != "collapsible_panel" {
						continue
					}
					label := el["header"].(map[string]any)["title"].(map[string]any)["content"].(string)
					rows := el["elements"].([]any)
					switch {
					case strings.Contains(label, "校对提示"):
						first = i
						if !strings.Contains(label, fmt.Sprintf("共 %d 处", tc.n)) || el["expanded"] != true {
							t.Error(label)
						}
						for _, row := range rows {
							if row.(map[string]any)["tag"] == "markdown" {
								visible++
							}
						}
					case strings.Contains(label, "另有"):
						tail = i
						if el["expanded"] != false || len(rows) != 1 || rows[0].(map[string]any)["tag"] != "markdown" {
							t.Fatal("折叠区应合成一个富文本组件")
						}
						folded = strings.Count(rows[0].(map[string]any)["content"].(string), "引文")
						if !strings.Contains(label, fmt.Sprintf("另有 %d 处", folded)) {
							t.Error(label)
						}
					case kind == "转载" && strings.Contains(label, "其余") && strings.Contains(label, "处校对"):
						tail = i
						if el["expanded"] != false || len(rows) != 1 {
							t.Fatal("转载溢出校对折叠区结构不对")
						}
						col := rows[0].(map[string]any)["columns"].([]any)[0].(map[string]any)
						inner := col["elements"].([]any)
						if len(inner) != 1 || inner[0].(map[string]any)["tag"] != "markdown" {
							t.Fatal("折叠区应合成一个富文本组件")
						}
						folded = strings.Count(inner[0].(map[string]any)["content"].(string), "引文")
						if !strings.Contains(label, fmt.Sprintf("其余 %d 处校对", folded)) {
							t.Error(label)
						}
					}
				}
				kept := visible + folded
				if (first >= 0) != (tc.n > 0) || visible != min(kept, 10) || (folded > 0 && tail != first+1) || (tc.n == 11 && folded != 1) || (kept < tc.n) != tc.trim {
					t.Fatalf("展开 %d，折叠 %d，总数 %d", visible, folded, tc.n)
				}
				text := opsCardBodyText(card)
				if strings.Count(text, "引文") != kept || strings.Count(text, "/结束") != kept {
					t.Fatal("存在半条提示")
				}
				for i := 1; i <= kept; i++ {
					if !strings.Contains(text, fmt.Sprintf("引文%03d/%s/结束", i, tc.evidence)) {
						t.Fatalf("第 %d 条不完整或实体损坏", i)
					}
				}
				if tc.trim {
					notice := fmt.Sprintf("其余 %d 处卡片里放不下，没有列出。", tc.n-kept)
					panel := nodes[first].(map[string]any)
					if strings.Count(text, notice) != 1 || strings.Contains(cardJSON(t, panel), notice) != (kept == 0) {
						t.Fatalf("遗漏数应为 %d", tc.n-kept)
					}
				} else if strings.Contains(text, "卡片里放不下") {
					t.Fatal("未超限不应省略")
				}
				t.Logf("总共 %d，展开 %d，折叠 %d，省略 %d，%d 字节", tc.n, visible, folded, tc.n-kept, len(raw))
			})
		}
	}
}

func TestOpsCardByteCeilingWithoutProof(t *testing.T) {
	huge := strings.Repeat("<&", 30000)
	j, f := opsProofExamples(11, "短")
	j.Summary, j.RiskHeadline, j.SourceURL = huge, huge, huge
	f.Draft.Body = []string{huge}
	f.Draft.Title = huge
	failed := opsExampleFlash(flashStageFailed)
	failed.Error = huge
	for _, card := range []map[string]any{buildReviewCardForCurrentState(j), buildFlashCard(f, opsExampleNow(), f.siteName()), buildFlashEditCard(f, f.siteName()), buildFlashCard(failed, opsExampleNow(), failed.siteName())} {
		if size := len(opsTestContent(t, card)); size > 28*1024 || !strings.Contains(opsCardBodyText(card), "内容太长") || strings.Contains(cardJSON(t, card), `"tag":"button"`) {
			t.Errorf("超长非校对内容未得到保护 %d", size)
		}
	}
}

func TestOpsProofreadExactByteBoundary(t *testing.T) {
	j, _ := opsProofExamples(11, "保留整条")
	size := func() string { return opsTestContent(t, buildReviewCardForCurrentState(j)) }
	j.Summary = "x" // 有摘要时会多一个组件，先把它算进去。
	j.Summary += strings.Repeat("a", 24*1024-len(size()))
	if raw := size(); len(raw) != 24*1024 || !strings.Contains(raw, "引文011/") {
		t.Errorf("恰好 24 KiB 时不应省略，实测 %d", len(raw))
	}
	j.Summary += "b"
	if raw := size(); len(raw) > 24*1024 || strings.Contains(raw, "引文011/") || !strings.Contains(raw, "引文010/") || !strings.Contains(raw, "其余 1 处卡片里放不下，没有列出。") {
		t.Errorf("多 1 字节时应从折叠末条开始，实测 %d", len(raw))
	}
	j.ProofreadReminder.Findings = nil
	j.Summary += strings.Repeat("a", 28*1024-len(size()))
	if raw := size(); len(raw) != 28*1024 || !strings.Contains(raw, "ops_reject_note_") || !strings.Contains(raw, "ops_approve_note_") {
		t.Errorf("没有校对时应保留到 28 KiB，实测 %d", len(raw))
	}
}
