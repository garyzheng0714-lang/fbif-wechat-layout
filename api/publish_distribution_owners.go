package main

// publish_distribution_owners.go — 分发负责人、校对负责人与手改周报接收人（2026-10-12 用户裁定：@ 固定负责人；
// 2026-10-13 校对提醒「@对应的人」；2026-10-15 手改周报私发）。
//
// 外发平台的标题、摘要或封面不合要求时，系统在审核卡下回复一条提醒，风险检查发现确定无疑的错误时也回复一条
// （publish_external_reminders.go、publish_proofread.go）：原创稿 @ 署名里的作者与编辑，没署名或对不上群里的人才
// @ 分发负责人、校对负责人（review_card_thread_byline.go）；
// 每周一把上周编辑手改最多的问题私信发给手改周报接收人（publish_edit_report_delivery.go）。
// 人只能从审核群成员里选：成员目录由审核应用实时读取，存的是这个应用下的 open_id，换审核应用后要重新选。

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/plaintext"
)

const maxPublishDistributionOwners = 10

const (
	publishOwnerRoleDistribution = "distribution"
	publishOwnerRoleProofread    = "proofread"
	publishOwnerRoleEditReport   = "edit_report"
)

// publishOwnersFor 某类负责人与他们的 open_id 所属的审核应用。
func publishOwnersFor(settings publishDeliverySettings, role string) ([]publishDistributionOwner, string) {
	switch role {
	case publishOwnerRoleProofread:
		return settings.ProofreadOwners, settings.ProofreadOwnersApp
	case publishOwnerRoleEditReport:
		return settings.EditReportOwners, settings.EditReportOwnersApp
	}
	return settings.DistributionOwners, settings.DistributionOwnersApp
}

func setPublishOwners(settings *publishDeliverySettings, role string, owners []publishDistributionOwner, app string) {
	switch role {
	case publishOwnerRoleProofread:
		settings.ProofreadOwners, settings.ProofreadOwnersApp = owners, app
	case publishOwnerRoleEditReport:
		settings.EditReportOwners, settings.EditReportOwnersApp = owners, app
	default:
		settings.DistributionOwners, settings.DistributionOwnersApp = owners, app
	}
}

type publishDistributionOwner struct {
	OpenID string `json:"open_id"`
	Name   string `json:"name,omitempty"`
}

func normalizePublishDistributionOwners(owners []publishDistributionOwner) []publishDistributionOwner {
	seen := map[string]bool{}
	out := make([]publishDistributionOwner, 0, len(owners))
	for _, owner := range owners {
		id := strings.TrimSpace(owner.OpenID)
		if !safePublishDeliveryID(id) || seen[id] || len(out) >= maxPublishDistributionOwners {
			continue
		}
		seen[id] = true
		out = append(out, publishDistributionOwner{OpenID: id, Name: plaintext.TruncateRunes(strings.TrimSpace(owner.Name), 64)})
	}
	return out
}

func publishDistributionOwnersView(settings publishDeliverySettings) map[string]any {
	return publishOwnersView(settings, publishOwnerRoleDistribution)
}

func publishOwnersView(settings publishDeliverySettings, role string) map[string]any {
	owners, app := publishOwnersFor(settings, role)
	if owners == nil {
		owners = []publishDistributionOwner{}
	}
	return map[string]any{
		"owners": owners,
		// 换了审核应用后原来的 open_id @ 不到人：后台提示重新选。
		"stale": len(owners) > 0 && app != settings.AppProfileID,
	}
}

type feishuChatMember struct {
	ID        string `json:"member_id"`
	Name      string `json:"name"`
	TenantKey string `json:"tenant_key"`
}

func (c *feishuNotifier) chatMembers(ctx context.Context, chatID string) ([]feishuChatMember, error) {
	// 凭证取不到原样报，不套「读取群成员失败」。
	if _, err := c.TenantAccessToken(ctx); err != nil {
		return nil, err
	}
	path := "/open-apis/im/v1/chats/" + url.PathEscape(chatID) + "/members"
	members, err := listFeishuChatPages("member_id_type", func(q url.Values, page *feishuChatPage[feishuChatMember]) error {
		return c.tenantGet(ctx, path, q, page)
	})
	if err != nil {
		return nil, fmt.Errorf("读取群成员失败: %w", err)
	}
	return members, nil
}

// 给选人界面和卡片的名单只含 open_id 和名字，不传组织标识。
func (c *feishuNotifier) listChatMembers(ctx context.Context, chatID string) ([]publishDistributionOwner, error) {
	members, err := c.chatMembers(ctx, chatID)
	if err != nil {
		return nil, err
	}
	out := make([]publishDistributionOwner, len(members))
	for i, m := range members {
		out[i] = publishDistributionOwner{OpenID: m.ID, Name: m.Name}
	}
	return out, nil
}

// publishDistributionOwnerCandidates 当前审核应用、当前审核群的全部成员（去重，按名字排序）。
func (p *publishPipeline) publishDistributionOwnerCandidates(ctx context.Context) ([]publishDistributionOwner, publishDeliverySettings, error) {
	if p.deliverySettings == nil {
		return nil, publishDeliverySettings{}, errors.New("发布通知配置存储未初始化")
	}
	settings, apps, err := p.deliverySettings.snapshotWithApps()
	if err != nil {
		return nil, settings, err
	}
	var members []publishDistributionOwner
	for _, chatID := range settings.ChatIDs {
		var list []publishDistributionOwner
		if p.distributionOwnerLister != nil {
			list, err = p.distributionOwnerLister(ctx, settings.AppProfileID, chatID)
		} else {
			var notifier *feishuNotifier
			notifier, err = p.configuredReviewNotifier(settings, apps, chatID)
			if err == nil {
				list, err = notifier.listChatMembers(ctx, chatID)
			}
		}
		if err != nil {
			return nil, settings, err
		}
		members = append(members, list...)
	}
	members = normalizePublishDistributionOwnersAll(members)
	sort.SliceStable(members, func(i, j int) bool { return members[i].Name < members[j].Name })
	return members, settings, nil
}

// normalizePublishDistributionOwnersAll 候选去重，不截数量。
func normalizePublishDistributionOwnersAll(owners []publishDistributionOwner) []publishDistributionOwner {
	seen := map[string]bool{}
	out := make([]publishDistributionOwner, 0, len(owners))
	for _, owner := range owners {
		id := strings.TrimSpace(owner.OpenID)
		if !safePublishDeliveryID(id) || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, publishDistributionOwner{OpenID: id, Name: plaintext.TruncateRunes(strings.TrimSpace(owner.Name), 64)})
	}
	return out
}

func registerPublishDistributionOwnerRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	mux.HandleFunc("GET /api/publish/delivery-settings/distribution-owners", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()
		candidates, settings, err := p.publishDistributionOwnerCandidates(ctx)
		if err != nil && p.deliverySettings == nil {
			writeError(w, http.StatusServiceUnavailable, err.Error())
			return
		}
		// 读不到群成员（还没配推送应用、飞书暂时不通）不算接口失败：已选的人照样返回，
		// 原因放在 candidates_error，后台在这一步里单独说明，不影响其他设置。
		// 几类负责人从同一份审核群成员里选：一次读成员，校对负责人放在 proofread、周报接收人放在 edit_report 里。
		view := publishDistributionOwnersView(settings)
		view["proofread"] = publishOwnersView(settings, publishOwnerRoleProofread)
		view["edit_report"] = publishOwnersView(settings, publishOwnerRoleEditReport)
		view["candidates"] = p.publishOwnerCandidatesWithProfiles(ctx, settings, candidates)
		if err != nil {
			view["candidates"] = []publishDistributionOwner{}
			view["candidates_error"] = err.Error()
		}
		writeJSON(w, http.StatusOK, view)
	}))

	mux.HandleFunc("PUT /api/publish/delivery-settings/distribution-owners", withPublishAdmin(auth, putPublishOwners(p, auth, publishOwnerRoleDistribution, "分发负责人")))
	mux.HandleFunc("PUT /api/publish/delivery-settings/proofread-owners", withPublishAdmin(auth, putPublishOwners(p, auth, publishOwnerRoleProofread, "校对负责人")))
	mux.HandleFunc("PUT /api/publish/delivery-settings/edit-report-owners", withPublishAdmin(auth, putPublishOwners(p, auth, publishOwnerRoleEditReport, "手改周报接收人")))
}

// putPublishOwners 保存某类负责人：只收审核群成员的 open_id，服务端按当前成员目录校验。
func putPublishOwners(p *publishPipeline, auth *authService, role, label string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		var body struct {
			OpenIDs []string `json:"open_ids"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&body); err != nil {
			writeError(w, http.StatusBadRequest, "invalid JSON")
			return
		}
		if len(body.OpenIDs) > maxPublishDistributionOwners {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("最多选 %d 位%s", maxPublishDistributionOwners, label))
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()
		candidates, settings, err := p.publishDistributionOwnerCandidates(ctx)
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, err.Error())
			return
		}
		byID := map[string]publishDistributionOwner{}
		for _, candidate := range candidates {
			byID[candidate.OpenID] = candidate
		}
		owners := make([]publishDistributionOwner, 0, len(body.OpenIDs))
		for _, id := range body.OpenIDs {
			owner, ok := byID[strings.TrimSpace(id)]
			if !ok {
				writeError(w, http.StatusBadRequest, "所选的人不在审核群里，请刷新后重新选择")
				return
			}
			owners = append(owners, owner)
		}
		current, apps, err := p.deliverySettings.resolve()
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, err.Error())
			return
		}
		targets := publishDeliverySelectionRequest{AppProfileID: settings.AppProfileID, ChatIDs: settings.ChatIDs}
		if !samePublishDeliveryTargets(targets, current) {
			writeError(w, http.StatusConflict, "审核应用或审核群刚刚变了，请刷新后重新选择")
			return
		}
		// 从成员查询前的快照修改，避免把再次查询时的中间值写回。
		current = settings
		setPublishOwners(&current, role, owners, current.AppProfileID)
		current.UpdatedBy = requestActor(r, auth).id()
		current.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		if !p.deliverySettings.saveSelection(w, settings, current) {
			return
		}
		written, _ := p.deliverySettings.Read()
		writeJSON(w, http.StatusOK, publishDeliverySettingsView(written, apps))
	}
}

// publishOwnerCandidate 后台选人用的审核群成员：带飞书头像、部门、职务，后台选人框照飞书的样子显示真实头像。
// 读不到资料（审核应用没开通讯录权限、飞书暂时不通）只少头像和部门职务，照样能选。
type publishOwnerCandidate struct {
	OpenID     string `json:"open_id"`
	Name       string `json:"name"`
	Avatar     string `json:"avatar,omitempty"`
	Department string `json:"department,omitempty"`
	JobTitle   string `json:"job_title,omitempty"`
}

type publishOwnerProfile struct {
	Avatar     string
	Department string
	JobTitle   string
}

func (p *publishPipeline) publishOwnerCandidatesWithProfiles(ctx context.Context, settings publishDeliverySettings, candidates []publishDistributionOwner) []publishOwnerCandidate {
	out := make([]publishOwnerCandidate, 0, len(candidates))
	ids := make([]string, 0, len(candidates))
	for _, c := range candidates {
		out = append(out, publishOwnerCandidate{OpenID: c.OpenID, Name: c.Name})
		ids = append(ids, c.OpenID)
	}
	if len(ids) == 0 {
		return out
	}
	profiles, err := p.publishOwnerProfiles(ctx, settings, ids)
	if err != nil {
		log.Printf("后台选人：读不到审核群成员的飞书头像和部门，只显示名字：%v", err)
	}
	for i := range out {
		profile := profiles[out[i].OpenID]
		out[i].Avatar, out[i].Department, out[i].JobTitle = profile.Avatar, profile.Department, profile.JobTitle
	}
	return out
}

func (p *publishPipeline) publishOwnerProfiles(ctx context.Context, settings publishDeliverySettings, openIDs []string) (map[string]publishOwnerProfile, error) {
	if p.distributionOwnerProfiler != nil {
		return p.distributionOwnerProfiler(ctx, settings.AppProfileID, openIDs)
	}
	if p.deliverySettings == nil || len(settings.ChatIDs) == 0 {
		return nil, errors.New("还没选审核应用和审核群")
	}
	_, apps, err := p.deliverySettings.snapshotWithApps()
	if err != nil {
		return nil, err
	}
	notifier, err := p.configuredReviewNotifier(settings, apps, settings.ChatIDs[0])
	if err != nil {
		return nil, err
	}
	return notifier.userProfiles(ctx, openIDs)
}

// userProfiles 按 open_id 一批 50 人读飞书通讯录（contact/v3/users/batch）：头像 avatar_72、职务、第一个部门的名字。
// 后台打开发布链路页时读一次：成员数 ÷ 50 次读人，加上不重复的部门数次读部门名；部门名读不到只少部门。
func (c *feishuNotifier) userProfiles(ctx context.Context, openIDs []string) (map[string]publishOwnerProfile, error) {
	if _, err := c.TenantAccessToken(ctx); err != nil {
		return nil, err
	}
	out := map[string]publishOwnerProfile{}
	firstDept := map[string]string{}
	for batch := range slices.Chunk(openIDs, 50) {
		values := url.Values{"user_id_type": {"open_id"}, "department_id_type": {"open_department_id"}, "user_ids": batch}
		var data struct {
			Items []struct {
				OpenID   string `json:"open_id"`
				JobTitle string `json:"job_title"`
				Avatar   struct {
					Avatar72 string `json:"avatar_72"`
				} `json:"avatar"`
				DepartmentIDs []string `json:"department_ids"`
			} `json:"items"`
		}
		if err := c.tenantGet(ctx, "/open-apis/contact/v3/users/batch", values, &data); err != nil {
			return out, fmt.Errorf("读取飞书用户资料失败: %w", err)
		}
		for _, item := range data.Items {
			out[item.OpenID] = publishOwnerProfile{Avatar: strings.TrimSpace(item.Avatar.Avatar72), JobTitle: plaintext.TruncateRunes(strings.TrimSpace(item.JobTitle), 64)}
			if len(item.DepartmentIDs) > 0 {
				firstDept[item.OpenID] = item.DepartmentIDs[0]
			}
		}
	}
	names := map[string]string{}
	for openID, deptID := range firstDept {
		name, seen := names[deptID]
		if !seen {
			var data struct {
				Department struct {
					Name string `json:"name"`
				} `json:"department"`
			}
			if err := c.tenantGet(ctx, "/open-apis/contact/v3/departments/"+url.PathEscape(deptID), url.Values{"department_id_type": {"open_department_id"}}, &data); err != nil {
				log.Printf("后台选人：读不到部门 %s 的名字：%v", deptID, err)
			}
			name = plaintext.TruncateRunes(strings.TrimSpace(data.Department.Name), 64)
			names[deptID] = name
		}
		profile := out[openID]
		profile.Department = name
		out[openID] = profile
	}
	return out, nil
}

// tenantGet 用审核应用的租户凭证读取群成员和通讯录。
func (c *feishuNotifier) tenantGet(ctx context.Context, path string, values url.Values, into any) error {
	return c.Do(ctx, feishu.Call{Method: http.MethodGet, Path: path, Query: values, Limit: 2 << 20, Words: feishu.Words{
		Unreachable: "飞书接口不可达: %w",
		Read:        "%w",
		Decode:      "飞书响应异常（HTTP %[1]d）: %[2]w",
		Failed:      "code=%d msg=%s",
	}}, into)
}
