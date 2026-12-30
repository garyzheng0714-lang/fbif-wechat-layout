package main

// publish_delivery.go — 发布审核通知的应用 / 群配置。
//
// 凭证始终来自服务端环境变量；持久化文件只保存“选了哪个应用、哪些群”。
// 群 ID 由当前登录用户的飞书群目录产生并在服务端校验，管理后台不提供
// 手填 ID/名称的入口。

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"reflect"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/durable"
)

const (
	publishDeliverySchema   = 1
	maxPublishDeliveryChats = 200
)

type feishuNotificationApp struct {
	ID        string
	Name      string
	AppID     string
	AppSecret string
}

// defaultFeishuNotificationApp 审核应用（FEISHU_APP_ID、FEISHU_APP_SECRET）：没配 FEISHU_NOTIFICATION_APPS_JSON 时
// 审核卡用它；P0 监控私聊和卡片回调长连接一直用它。缺一项回 false。
func defaultFeishuNotificationApp() (feishuNotificationApp, bool) {
	appID, appSecret := feishuReviewAppSetting()
	if appID == "" || appSecret == "" {
		return feishuNotificationApp{}, false
	}
	return feishuNotificationApp{ID: "default", Name: "FBIF文章排版工具", AppID: appID, AppSecret: appSecret}, true
}

// notificationAppsFromEnvironment 审核卡可选的飞书应用（FEISHU_NOTIFICATION_APPS_JSON）；没配就只有默认审核应用。
func notificationAppsFromEnvironment() ([]feishuNotificationApp, error) {
	raw := feishuNotificationAppsSetting()
	if raw == "" {
		if app, ok := defaultFeishuNotificationApp(); ok {
			return []feishuNotificationApp{app}, nil
		}
		return []feishuNotificationApp{}, nil
	}
	var input []struct {
		ID        string `json:"id"`
		Name      string `json:"name"`
		AppID     string `json:"app_id"`
		AppSecret string `json:"app_secret"`
	}
	if err := json.Unmarshal([]byte(raw), &input); err != nil {
		return nil, errors.New("FEISHU_NOTIFICATION_APPS_JSON 不是有效 JSON")
	}
	if len(input) == 0 || len(input) > 20 {
		return nil, errors.New("FEISHU_NOTIFICATION_APPS_JSON 必须包含 1 到 20 个应用")
	}
	seen := make(map[string]struct{}, len(input))
	apps := make([]feishuNotificationApp, 0, len(input))
	for _, item := range input {
		id := strings.TrimSpace(item.ID)
		name := strings.TrimSpace(item.Name)
		appID := strings.TrimSpace(item.AppID)
		secret := strings.TrimSpace(item.AppSecret)
		if !safePublishDeliveryID(id) || name == "" || len([]rune(name)) > 80 || appID == "" || secret == "" {
			return nil, errors.New("FEISHU_NOTIFICATION_APPS_JSON 包含无效应用")
		}
		if _, ok := seen[id]; ok {
			return nil, fmt.Errorf("FEISHU_NOTIFICATION_APPS_JSON 存在重复应用 %q", id)
		}
		seen[id] = struct{}{}
		apps = append(apps, feishuNotificationApp{ID: id, Name: name, AppID: appID, AppSecret: secret})
	}
	return apps, nil
}

type publishDeliverySettings struct {
	SchemaVersion int      `json:"schema_version"`
	AppProfileID  string   `json:"app_profile_id"`
	ChatIDs       []string `json:"chat_ids"`
	AutoPublish   bool     `json:"auto_publish,omitempty"`
	// 分发负责人：外发待修改时在审核卡下 @ 的人。open_id 按应用区分，只对
	// DistributionOwnersApp 这个审核应用有效（publish_distribution_owners.go）。
	DistributionOwners    []publishDistributionOwner `json:"distribution_owners,omitempty"`
	DistributionOwnersApp string                     `json:"distribution_owners_app,omitempty"`
	// 校对负责人：风险检查发现确定无疑的错误时在审核卡下 @ 的人（publish_proofread.go），同样按应用区分。
	ProofreadOwners    []publishDistributionOwner `json:"proofread_owners,omitempty"`
	ProofreadOwnersApp string                     `json:"proofread_owners_app,omitempty"`
	// 手改周报接收人：每周一私信收到上周编辑手改最多的问题（publish_edit_report_delivery.go），同样按应用区分。
	EditReportOwners    []publishDistributionOwner `json:"edit_report_owners,omitempty"`
	EditReportOwnersApp string                     `json:"edit_report_owners_app,omitempty"`
	UpdatedBy           string                     `json:"updated_by,omitempty"`
	UpdatedAt           string                     `json:"updated_at,omitempty"`
}

type publishDeliverySelectionRequest struct {
	AppProfileID string   `json:"app_profile_id"`
	ChatIDs      []string `json:"chat_ids"`
	AutoPublish  bool     `json:"auto_publish"`
}

type publishDeliverySettingsStore struct {
	durable.Doc[publishDeliverySettings]
}

func newPublishDeliverySettingsStore(path string) *publishDeliverySettingsStore {
	s := &publishDeliverySettingsStore{}
	s.Path = strings.TrimSpace(path)
	s.Spec = durable.Spec[publishDeliverySettings]{
		Tmp: ".publish-delivery-*.tmp", DirPerm: 0o700, EmptyOK: true,
		Fresh: func() publishDeliverySettings { return publishDeliverySettings{SchemaVersion: publishDeliverySchema} },
		// 还没在后台存过：沿用旧的单个审核群配置。
		Missing: func() publishDeliverySettings {
			return publishDeliverySettings{SchemaVersion: publishDeliverySchema, ChatIDs: legacyPublishReviewChatIDs()}
		},
		Loaded: normalizePublishDeliverySettings,
		Fail: func(op durable.Op, _ string, err error) error {
			return fmt.Errorf("%s发布通知配置失败: %w", [...]string{durable.OpRead: "读取", durable.OpDecode: "解析", durable.OpEncode: "编码", durable.OpWrite: "写"}[op], err)
		},
	}
	return s
}

func publishDeliverySettingsPath(rulesPath string) string {
	if explicit := deliverySettingsPathSetting(); explicit != "" {
		return explicit
	}
	if strings.TrimSpace(rulesPath) != "" {
		return filepath.Join(filepath.Dir(rulesPath), "publish-delivery.json")
	}
	return filepath.Join(defaultDataDir, "publish-delivery.json")
}

func safePublishDeliveryID(value string) bool {
	value = strings.TrimSpace(value)
	if value == "" || len(value) > 256 {
		return false
	}
	for _, r := range value {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') ||
			(r >= '0' && r <= '9') || r == '_' || r == '-' {
			continue
		}
		return false
	}
	return true
}

func normalizePublishChatIDs(ids []string) ([]string, error) {
	if len(ids) > maxPublishDeliveryChats {
		return nil, fmt.Errorf("最多选择 %d 个审核群", maxPublishDeliveryChats)
	}
	seen := make(map[string]struct{}, len(ids))
	out := make([]string, 0, len(ids))
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if !safePublishDeliveryID(id) {
			return nil, fmt.Errorf("审核群选择无效")
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out, nil
}

func normalizePublishDeliverySettings(settings publishDeliverySettings) (publishDeliverySettings, error) {
	settings.SchemaVersion = publishDeliverySchema
	settings.AppProfileID = strings.TrimSpace(settings.AppProfileID)
	ids, err := normalizePublishChatIDs(settings.ChatIDs)
	if err != nil {
		return publishDeliverySettings{}, err
	}
	settings.ChatIDs = ids
	settings.DistributionOwners = normalizePublishDistributionOwners(settings.DistributionOwners)
	settings.DistributionOwnersApp = strings.TrimSpace(settings.DistributionOwnersApp)
	if len(settings.DistributionOwners) == 0 {
		settings.DistributionOwnersApp = ""
	}
	settings.ProofreadOwners = normalizePublishDistributionOwners(settings.ProofreadOwners)
	settings.ProofreadOwnersApp = strings.TrimSpace(settings.ProofreadOwnersApp)
	if len(settings.ProofreadOwners) == 0 {
		settings.ProofreadOwnersApp = ""
	}
	settings.EditReportOwners = normalizePublishDistributionOwners(settings.EditReportOwners)
	settings.EditReportOwnersApp = strings.TrimSpace(settings.EditReportOwnersApp)
	if len(settings.EditReportOwners) == 0 {
		settings.EditReportOwnersApp = ""
	}
	settings.UpdatedBy = strings.TrimSpace(settings.UpdatedBy)
	settings.UpdatedAt = strings.TrimSpace(settings.UpdatedAt)
	return settings, nil
}

func legacyPublishReviewChatIDs() []string {
	chatID := feishuReviewChatID()
	if chatID == "" {
		return []string{}
	}
	return []string{chatID}
}

var errPublishDeliveryStale = errors.New("审核配置刚刚变了，请刷新后重试")

func (s *publishDeliverySettingsStore) write(settings publishDeliverySettings) error {
	return s.writeIfCurrent(nil, settings)
}

func (s *publishDeliverySettingsStore) saveSelection(w http.ResponseWriter, before, after publishDeliverySettings) bool {
	err := s.writeIfCurrent(&before, after)
	if errors.Is(err, errPublishDeliveryStale) {
		writeError(w, http.StatusConflict, err.Error())
		return false
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return false
	}
	return true
}

func (s *publishDeliverySettingsStore) writeIfCurrent(before *publishDeliverySettings, settings publishDeliverySettings) error {
	settings, err := normalizePublishDeliverySettings(settings)
	if err != nil {
		return err
	}
	s.Mu.Lock()
	defer s.Mu.Unlock()
	if strings.TrimSpace(s.Path) == "" {
		return errors.New("发布通知配置路径为空")
	}
	// 设置变更和负责人选择共用一份文档。校验旧快照后持锁写入，避免相互覆盖。
	if before != nil {
		disk, _, err := publishDeliveryWithApps(s.ReadLocked())
		if err != nil {
			return err
		}
		if !reflect.DeepEqual(*before, disk) {
			return errPublishDeliveryStale
		}
	}
	return s.WriteLocked(settings)
}

// readWithApps 保留已下线的选择供管理端修复。实际投递须经 resolve 校验。
func (s *publishDeliverySettingsStore) readWithApps() (publishDeliverySettings, []feishuNotificationApp, error) {
	return publishDeliveryWithApps(s.Read())
}

func publishDeliveryWithApps(settings publishDeliverySettings, err error) (publishDeliverySettings, []feishuNotificationApp, error) {
	if err != nil {
		return publishDeliverySettings{}, nil, err
	}
	apps, err := notificationAppsFromEnvironment()
	if err != nil {
		return publishDeliverySettings{}, nil, err
	}
	if settings.AppProfileID == "" && len(apps) > 0 {
		settings.AppProfileID = apps[0].ID
	}
	return settings, apps, nil
}

func (settings publishDeliverySettings) appUnavailable(apps []feishuNotificationApp) bool {
	if settings.AppProfileID == "" {
		return false
	}
	_, ok := notificationAppByID(apps, settings.AppProfileID)
	return !ok
}

func (s *publishDeliverySettingsStore) resolve() (publishDeliverySettings, []feishuNotificationApp, error) {
	settings, apps, err := s.readWithApps()
	if err != nil {
		return publishDeliverySettings{}, nil, err
	}
	if settings.appUnavailable(apps) {
		return publishDeliverySettings{}, nil, fmt.Errorf("发布通知应用 %q 未配置凭证", settings.AppProfileID)
	}
	return settings, apps, nil
}

func notificationAppByID(apps []feishuNotificationApp, id string) (feishuNotificationApp, bool) {
	for _, app := range apps {
		if app.ID == strings.TrimSpace(id) {
			return app, true
		}
	}
	return feishuNotificationApp{}, false
}

func (s *publishDeliverySettingsStore) snapshot() (publishDeliverySettings, error) {
	settings, _, err := s.resolve()
	if err != nil {
		return publishDeliverySettings{}, err
	}
	if settings.AppProfileID == "" || len(settings.ChatIDs) == 0 {
		return publishDeliverySettings{}, errors.New("发布审核通知尚未选择应用和审核群")
	}
	return settings, nil
}

func publishDeliverySettingsView(settings publishDeliverySettings, apps []feishuNotificationApp) map[string]any {
	views := make([]map[string]any, 0, len(apps))
	for _, app := range apps {
		views = append(views, map[string]any{"id": app.ID, "name": app.Name})
	}
	view := map[string]any{
		"settings": map[string]any{
			"app_profile_id": settings.AppProfileID,
			"chat_ids":       settings.ChatIDs,
			"auto_publish":   settings.AutoPublish,
			"updated_by":     settings.UpdatedBy,
			"updated_at":     settings.UpdatedAt,
		},
		"distribution_owners": publishDistributionOwnersView(settings),
		"proofread_owners":    publishOwnersView(settings, publishOwnerRoleProofread),
		"edit_report_owners":  publishOwnersView(settings, publishOwnerRoleEditReport),
		"apps":                views,
	}
	if settings.appUnavailable(apps) {
		view["app_unavailable"] = true
	}
	return view
}

func publishDeliveryChatSet(chats []feishuChat) map[string]struct{} {
	set := make(map[string]struct{}, len(chats))
	for _, chat := range chats {
		if id := strings.TrimSpace(chat.ChatID); id != "" {
			set[id] = struct{}{}
		}
	}
	return set
}

func validatePublishDeliveryChatSelection(ids []string, chats []feishuChat) error {
	normalized, err := normalizePublishChatIDs(ids)
	if err != nil {
		return err
	}
	if len(normalized) == 0 {
		return errors.New("至少选择一个审核群")
	}
	available := publishDeliveryChatSet(chats)
	for _, id := range normalized {
		if _, ok := available[id]; !ok {
			return errors.New("所选审核群不在当前登录账号可见列表中，请刷新后重新选择")
		}
	}
	return nil
}

// enqueueReviewNotification 在待审核事件第一次落库时固化投递目标。后续即使
// 管理后台切换应用或群，已生成的审核卡仍会由原应用更新原群中的原消息。
//
// 运营稿用同一个审核应用，群换成网站自动运营群（foodTalksAutoOpsChatID），不进文章审核群；没配那个群就不发卡。
func (p *publishPipeline) enqueueReviewNotification(job *publishJob) {
	if job.Group != nil {
		job.ReviewDeliveryChatIDs = []string{job.Group.ReviewChat()}
	} else if p != nil && p.deliverySettings != nil {
		if settings, err := p.deliverySettings.snapshot(); err == nil {
			job.ReviewDeliveryAppID = settings.AppProfileID
			job.ReviewDeliveryChatIDs = append([]string(nil), settings.ChatIDs...)
			if job.reviewedInOpsChat() {
				job.ReviewDeliveryChatIDs = nil
				if chat := foodTalksAutoOpsChatID(); chat != "" {
					job.ReviewDeliveryChatIDs = []string{chat}
				}
			}
		} else {
			// 不把配置缺失伪装成成功；通知 outbox 仍然保留，管理员补齐
			// 配置后可通过通知重放恢复。
			job.NotificationError = err.Error()
		}
	}
	enqueuePublishNotification(job, publishNotificationReviewPending)
	if job.reviewedInOpsChat() && len(job.ReviewDeliveryChatIDs) == 0 {
		job.NotificationError = errOpsNoReviewChat.Error()
	}
}

var errOpsNoReviewChat = errors.New("没配网站自动运营群（中台 " + foodTalksAutoOpsChatEnv + "），运营稿不发卡")

func (p *publishPipeline) reviewDeliveryForJob(job publishJob) (publishDeliverySettings, []feishuNotificationApp, error) {
	if origin := job.Group; origin != nil {
		if !reprintOpsLine.owns(job) || origin.ChatID == "" || origin.ReviewChat() != foodTalksAutoOpsChatID() {
			return publishDeliverySettings{}, nil, errOpsNoReviewChat
		}
		apps, err := notificationAppsFromEnvironment()
		if err != nil {
			return publishDeliverySettings{}, nil, err
		}
		for _, app := range apps {
			if app.AppID == origin.AppID {
				return publishDeliverySettings{SchemaVersion: publishDeliverySchema, AppProfileID: app.ID, ChatIDs: []string{origin.ReviewChat()}}, apps, nil
			}
		}
		return publishDeliverySettings{}, nil, errors.New("原群发稿应用未配置")
	}
	// 运营稿只发网站自动运营群：任务上没记群就报错，绝不退回文章审核群。
	if job.reviewedInOpsChat() && len(job.ReviewDeliveryChatIDs) == 0 {
		return publishDeliverySettings{}, nil, errOpsNoReviewChat
	}
	if p != nil && p.deliverySettings != nil {
		if strings.TrimSpace(job.ReviewDeliveryAppID) != "" && len(job.ReviewDeliveryChatIDs) > 0 {
			apps, err := notificationAppsFromEnvironment()
			if err != nil {
				return publishDeliverySettings{}, nil, err
			}
			if _, ok := notificationAppByID(apps, job.ReviewDeliveryAppID); !ok {
				return publishDeliverySettings{}, nil, fmt.Errorf("任务使用的审核应用 %q 当前未配置凭证", job.ReviewDeliveryAppID)
			}
			return publishDeliverySettings{
				SchemaVersion: publishDeliverySchema,
				AppProfileID:  strings.TrimSpace(job.ReviewDeliveryAppID),
				ChatIDs:       append([]string(nil), job.ReviewDeliveryChatIDs...),
			}, apps, nil
		}
		return p.deliverySettings.snapshotWithApps()
	}
	return publishDeliverySettings{}, nil, errors.New("发布审核投递配置未启用")
}

func (s *publishDeliverySettingsStore) snapshotWithApps() (publishDeliverySettings, []feishuNotificationApp, error) {
	settings, apps, err := s.resolve()
	if err != nil {
		return publishDeliverySettings{}, nil, err
	}
	if settings.AppProfileID == "" || len(settings.ChatIDs) == 0 {
		return publishDeliverySettings{}, nil, errors.New("发布审核通知尚未选择应用和审核群")
	}
	return settings, apps, nil
}

func reviewCardMessageID(job publishJob, chatID string) string {
	chatID = strings.TrimSpace(chatID)
	if chatID != "" && job.ReviewCardMsgIDs != nil {
		if id := strings.TrimSpace(job.ReviewCardMsgIDs[chatID]); id != "" {
			return id
		}
		// map 时代的任务：目标群在 map 里没有记录，就是没往这个群发过卡，必须发新卡。
		// 不得回落到旧单值字段——它不带群信息，切换审核群后回落等于把「更新旧群里的
		// 旧卡」误当成「已发到新群」，新群永远收不到卡（2026-08-14 切群实测：#78/#80
		// 重排后的审核卡被原位更新进旧群，新群零消息，发送记录却显示成功）。
		return ""
	}
	// 旧任务（map 从未建立）只有一个 message_id；目标群唯一时按历史行为沿用。
	if chatID == "" || len(job.ReviewDeliveryChatIDs) <= 1 {
		return strings.TrimSpace(job.ReviewCardMsgID)
	}
	return ""
}

func (p *publishPipeline) configuredReviewNotifier(settings publishDeliverySettings, apps []feishuNotificationApp, chatID string) (*feishuNotifier, error) {
	app, ok := notificationAppByID(apps, settings.AppProfileID)
	if !ok {
		return nil, fmt.Errorf("审核应用 %q 未配置凭证", settings.AppProfileID)
	}
	// 收指令和发结果是同一个应用、同一个群时，共用已认证的客户端。
	if p.group != nil && p.group.bot != nil && chatID == p.group.bot.receiveID && app.AppID == p.group.bot.AppID && app.AppSecret == p.group.bot.AppSecret {
		return p.group.bot, nil
	}
	notifier := newFeishuNotifierForProfile(app, chatID)
	if notifier == nil {
		return nil, errors.New("审核应用凭证或群配置不完整")
	}
	return notifier, nil
}

func (p *publishPipeline) updateConfiguredReviewCard(ctx context.Context, job publishJob, chatID, messageID string, card map[string]any) error {
	settings, apps, err := p.reviewDeliveryForJob(job)
	if err != nil {
		return err
	}
	notifier, err := p.configuredReviewNotifier(settings, apps, chatID)
	if err != nil {
		return err
	}
	return notifier.updateCard(ctx, messageID, card)
}

func (p *publishPipeline) sendConfiguredReviewCard(ctx context.Context, job publishJob, chatID string, card map[string]any) (string, error) {
	settings, apps, err := p.reviewDeliveryForJob(job)
	if err != nil {
		return "", err
	}
	notifier, err := p.configuredReviewNotifier(settings, apps, chatID)
	if err != nil {
		return "", err
	}
	if job.Group != nil {
		if !job.Group.CrossChat() {
			return notifier.replyCardWithUUID(ctx, job.Group.MessageID, card, job.Group.ReviewUUID())
		}
		return notifier.sendCardWithUUID(ctx, card, job.Group.ReviewUUID())
	}
	return notifier.sendCardWithID(ctx, card)
}

func (p *publishPipeline) uploadReviewCoverForJob(ctx context.Context, job publishJob) (string, error) {
	if p != nil && p.deliverySettings != nil {
		settings, apps, err := p.reviewDeliveryForJob(job)
		if err != nil {
			return "", err
		}
		if len(settings.ChatIDs) == 0 {
			return "", errors.New("没有配置审核群")
		}
		notifier, err := p.configuredReviewNotifier(settings, apps, settings.ChatIDs[0])
		if err != nil {
			return "", err
		}
		return notifier.uploadImageByURL(ctx, job.CoverURL)
	}
	if p.coverImgKey == nil {
		return "", errors.New("封面上传器未配置")
	}
	return p.coverImgKey(ctx, job.CoverURL)
}

func samePublishDeliveryTargets(body publishDeliverySelectionRequest, current publishDeliverySettings) bool {
	if strings.TrimSpace(body.AppProfileID) != strings.TrimSpace(current.AppProfileID) {
		return false
	}
	left, err := normalizePublishChatIDs(body.ChatIDs)
	if err != nil || len(left) == 0 {
		return false
	}
	right, err := normalizePublishChatIDs(current.ChatIDs)
	if err != nil || len(right) != len(left) {
		return false
	}
	seen := make(map[string]struct{}, len(right))
	for _, id := range right {
		seen[id] = struct{}{}
	}
	for _, id := range left {
		if _, ok := seen[id]; !ok {
			return false
		}
	}
	return true
}

func publishDeliverySelectionFromRequest(body publishDeliverySelectionRequest, current publishDeliverySettings, apps []feishuNotificationApp, chats []feishuChat, actor string) (publishDeliverySettings, error) {
	appID := strings.TrimSpace(body.AppProfileID)
	if appID == "" {
		return publishDeliverySettings{}, errors.New("请选择审核应用")
	}
	if _, ok := notificationAppByID(apps, appID); !ok {
		return publishDeliverySettings{}, errors.New("所选审核应用未配置或已下线")
	}
	chatIDs, err := normalizePublishChatIDs(body.ChatIDs)
	if err != nil {
		return publishDeliverySettings{}, err
	}
	if err := validatePublishDeliveryChatSelection(chatIDs, chats); err != nil {
		return publishDeliverySettings{}, err
	}
	settings := publishDeliverySettings{
		SchemaVersion: publishDeliverySchema,
		AppProfileID:  appID,
		ChatIDs:       chatIDs,
		AutoPublish:   body.AutoPublish,
		UpdatedBy:     strings.TrimSpace(actor),
		UpdatedAt:     time.Now().UTC().Format(time.RFC3339),
	}
	// 分发、校对负责人与周报接收人的 open_id 只在原应用下有效：换了审核应用就要重新选。
	if current.DistributionOwnersApp == appID {
		settings.DistributionOwners = current.DistributionOwners
		settings.DistributionOwnersApp = current.DistributionOwnersApp
	}
	if current.ProofreadOwnersApp == appID {
		settings.ProofreadOwners = current.ProofreadOwners
		settings.ProofreadOwnersApp = current.ProofreadOwnersApp
	}
	if current.EditReportOwnersApp == appID {
		settings.EditReportOwners = current.EditReportOwners
		settings.EditReportOwnersApp = current.EditReportOwnersApp
	}
	return settings, nil
}

func registerPublishDeliverySettingsRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	// 发布链路配置只返回应用名称和当前登录用户可选的群 ID；应用密钥永不
	// 出现在响应里，群名称也只来自 /api/feishu/chats 的实时目录。
	mux.HandleFunc("GET /api/publish/delivery-settings", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		store := p.deliverySettings
		if store == nil {
			store = newPublishDeliverySettingsStore("")
		}
		settings, apps, err := store.readWithApps()
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, publishDeliverySettingsView(settings, apps))
	}))

	mux.HandleFunc("PUT /api/publish/delivery-settings", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		if p.deliverySettings == nil {
			writeError(w, http.StatusServiceUnavailable, "发布通知配置存储未初始化")
			return
		}
		var body publishDeliverySelectionRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10)).Decode(&body); err != nil {
			writeError(w, http.StatusBadRequest, "invalid JSON")
			return
		}
		current, apps, err := p.deliverySettings.readWithApps()
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, err.Error())
			return
		}
		actor := requestActor(r, auth).id()
		if samePublishDeliveryTargets(body, current) {
			if body.AutoPublish && current.appUnavailable(apps) {
				writeError(w, http.StatusBadRequest, "所选审核应用未配置或已下线")
				return
			}
			settings := current
			settings.AutoPublish = body.AutoPublish
			settings.UpdatedBy = actor
			settings.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
			if !p.deliverySettings.saveSelection(w, current, settings) {
				return
			}
			writeJSON(w, http.StatusOK, publishDeliverySettingsView(settings, apps))
			return
		}
		if auth == nil {
			writeError(w, http.StatusServiceUnavailable, "改审核群需要飞书登录服务")
			return
		}
		user, err := auth.requireFeishuUser(r)
		if err != nil {
			writeFeishuChatError(w, err)
			return
		}
		chats, err := auth.listFeishuChats(r.Context(), user)
		if err != nil {
			writeFeishuChatError(w, err)
			return
		}
		if actor == "" {
			actor = strings.TrimSpace(user.FeishuOpenID)
		}
		settings, err := publishDeliverySelectionFromRequest(body, current, apps, chats, actor)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if !p.deliverySettings.saveSelection(w, current, settings) {
			return
		}
		writeJSON(w, http.StatusOK, publishDeliverySettingsView(settings, apps))
	}))
}

// opsChatCards 用审核卡那个飞书应用往网站自动运营群发卡；应用每次现取，管理后台换了应用不用重启。
type opsChatCards struct {
	chat     string
	members  *opsMemberCache
	notifier func() (*feishuNotifier, error)
}

// opsChatCards 往 chat 发卡的发卡器（快讯、客户投稿、每日抽查共用）。
func (p *publishPipeline) opsChatCards(chat string) opsChatCards {
	return opsChatCards{chat: chat, members: &p.opsMembers, notifier: func() (*feishuNotifier, error) {
		if chat == "" || p.deliverySettings == nil {
			return nil, errors.New("未配置网站自动运营群或审核应用")
		}
		settings, apps, err := p.deliverySettings.resolve()
		if err != nil {
			return nil, err
		}
		return p.configuredReviewNotifier(settings, apps, chat)
	}}
}

func (s opsChatCards) ChatID() string { return s.chat }

func (s opsChatCards) Send(ctx context.Context, card map[string]any) (string, error) {
	n, err := s.notifier()
	if err != nil {
		return "", err
	}
	return n.sendCardWithID(ctx, card)
}

func (s opsChatCards) Update(ctx context.Context, messageID string, card map[string]any) error {
	n, err := s.notifier()
	if err != nil {
		return err
	}
	return n.updateCard(ctx, messageID, card)
}

// appID 现在往这个群发卡的飞书应用（img_key 跟着应用走）。
func (s opsChatCards) appID() (string, error) {
	n, err := s.notifier()
	if err != nil {
		return "", err
	}
	return n.AppID, nil
}

// uploadImage 把一张图传到发卡的飞书应用，回卡片 img 用的 img_key。
func (s opsChatCards) uploadImage(ctx context.Context, data []byte) (string, error) {
	n, err := s.notifier()
	if err != nil {
		return "", err
	}
	return n.uploadImageBytes(ctx, "cover.jpg", data)
}
