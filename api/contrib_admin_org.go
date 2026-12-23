package main

// contrib_admin_org.go — 客户投稿管理后台的组织架构与服务端权限：
//   1. 郑梽煌（FJY632B9P3E:on_b1205f9f75e166970df1a4eed95894a6）为超级管理员；
//   2. 审批权限直接以 FBIF-登录中心 在 X-FBIF-User 里下发的实时部门链为准（由 HR系统 飞书通讯录事件触发更新），
//      凡部门链包含「媒体部」（含全部子部门）即默认可审批，无需在业务系统里轮询或扫描飞书通讯录；
//   3. 莫特（陈实）与贝拉默认特批可审批，特批名单持久化在 contrib-admin-access.json 并常驻内存，仅超级管理员可增减；
//   4. 其余公司内部飞书同事（company_code == FJY632B9P3E）可查看稿件与参与内部讨论，无审批与权限管理能力；
//   5. 仅权限管理页展示媒体部成员与增删特批人员时，向同机 HR系统 独立只读组织端口（127.0.0.1:8092）读取实时在职名录。

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"fbif-wechat-layout/api/internal/durable"
	"fbif-wechat-layout/api/internal/plaintext"
)

const (
	contribAdminCompanyCode = "FJY632B9P3E"
	contribSuperAdminID     = "FJY632B9P3E:on_b1205f9f75e166970df1a4eed95894a6" // 郑梽煌
	contribMediaDeptName    = "媒体部"

	defaultHROrgDirectoryURL    = "http://127.0.0.1:8092/internal/org-directory"
	hrOrgDirectoryTimeout       = 3 * time.Second
	hrOrgDirectoryMaxBytes      = 4 << 20
	hrOrgDirectoryMaxAge        = 24 * time.Hour
	hrOrgDirectoryMaxFutureSkew = 5 * time.Minute
	contribExtraLoadRetryEvery  = 30 * time.Second
)

var (
	contribDefaultExtraAdminIDs = []string{
		"FJY632B9P3E:on_b74c068f5b85658d620088dca634d5b0", // 陈实（Mote莫特）
		"FJY632B9P3E:on_7135a73093defb9571db7ec905e7d862", // 贝拉（Isabella）
	}
	hrOrgRevFormat = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

	errContribOrgUnavailable = errors.New("组织架构服务暂时不可用")
	errContribInvalidMember  = errors.New("包含不在职或无效的同事编号")
)

type contribAdminCaller struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	CompanyCode string   `json:"company_code"`
	Department  string   `json:"department,omitempty"`
	Departments []string `json:"departments,omitempty"`
}

type contribAdminStaff struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Alias        string `json:"alias,omitempty"`
	Department   string `json:"department"`
	JobTitle     string `json:"jobTitle"`
	IsMediaDept  bool   `json:"isMediaDept,omitempty"`
	IsSuperAdmin bool   `json:"isSuperAdmin,omitempty"`
}

type contribAdminAccess struct {
	Level           string `json:"level"`
	Label           string `json:"label"`
	TagColor        string `json:"tagColor"`
	CanReview       bool   `json:"canReview"`
	CanManageAccess bool   `json:"canManageAccess"`
	CanViewAccess   bool   `json:"canViewAccess"`
	Source          string `json:"source"`
}

type contribAdminAccessDoc struct {
	SchemaVersion int      `json:"schema_version"`
	ExtraAdminIDs []string `json:"extra_admin_ids"`
	UpdatedAt     string   `json:"updated_at,omitempty"`
	UpdatedBy     string   `json:"updated_by,omitempty"`
}

type contribAdminService struct {
	accessPath     string
	orgDirURL      string
	httpClient     *http.Client
	fetchDirectory func(ctx context.Context) ([]contribAdminStaff, error)
	now            func() time.Time

	mu                sync.Mutex
	extraLoaded       bool
	extraLoadFailedAt time.Time           // 文件损坏/读取失败时退避重读，避免逐请求读盘
	extraIDs          []string            // 启动读盘、写盘成功后原子更新，避免逐请求读盘
	lastDir           []contribAdminStaff // 仅用于权限管理页展示兜底，绝不用于保存校验
}

func newContribAdminService(dataDir string, fetchFn func(context.Context) ([]contribAdminStaff, error), nowFn func() time.Time) *contribAdminService {
	if nowFn == nil {
		nowFn = time.Now
	}
	s := &contribAdminService{
		accessPath:     filepath.Join(dataDir, "contrib-admin-access.json"),
		fetchDirectory: fetchFn,
		now:            nowFn,
	}
	s.mu.Lock()
	s.ensureExtraLoadedLocked()
	s.mu.Unlock()
	return s
}

func newContribAdminServiceFromEnv(dataDir string) *contribAdminService {
	s := newContribAdminService(dataDir, nil, time.Now)
	s.orgDirURL = defaultHROrgDirectoryURL
	s.httpClient = &http.Client{
		Timeout: hrOrgDirectoryTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	s.fetchDirectory = s.fetchHROrgDirectory
	return s
}

func (s *contribAdminService) nowTime() time.Time {
	if s.now != nil {
		return s.now()
	}
	return time.Now()
}

// fetchFreshDirectory 强拉最新在职名录，不使用陈旧缓存（用于保存特批名单时的严格校验）。
func (s *contribAdminService) fetchFreshDirectory(ctx context.Context) ([]contribAdminStaff, error) {
	if s.fetchDirectory == nil {
		return nil, errContribOrgUnavailable
	}
	list, err := s.fetchDirectory(ctx)
	if err != nil {
		return nil, fmt.Errorf("%w：%v", errContribOrgUnavailable, err)
	}
	if len(list) == 0 {
		return nil, fmt.Errorf("%w：名录为空", errContribOrgUnavailable)
	}
	sortContribAdminDirectory(list)
	s.mu.Lock()
	s.lastDir = slices.Clone(list)
	s.mu.Unlock()
	return list, nil
}

// directorySnapshot 用于权限管理页展示：优先读最新实时名录，HR系统 短暂重启时允许退回内存最近快照（带 degraded 标记）。
func (s *contribAdminService) directorySnapshot(ctx context.Context) ([]contribAdminStaff, bool, error) {
	list, err := s.fetchFreshDirectory(ctx)
	if err == nil {
		return list, false, nil
	}
	log.Printf("contrib-admin: 读取 HR 组织架构快照失败：%v", err)
	s.mu.Lock()
	fallback := slices.Clone(s.lastDir)
	s.mu.Unlock()
	if len(fallback) > 0 {
		return fallback, true, nil
	}
	return nil, true, err
}

func (s *contribAdminService) fetchHROrgDirectory(ctx context.Context) ([]contribAdminStaff, error) {
	if s.orgDirURL == "" {
		return nil, errors.New("组织架构快照地址为空")
	}
	client := s.httpClient
	if client == nil {
		client = &http.Client{Timeout: hrOrgDirectoryTimeout}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.orgDirURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return nil, fmt.Errorf("HR 组织架构接口返回 HTTP %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, hrOrgDirectoryMaxBytes+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > hrOrgDirectoryMaxBytes {
		return nil, errors.New("HR 组织架构响应过大")
	}
	var doc struct {
		SchemaVersion int    `json:"schema_version"`
		Revision      string `json:"revision"`
		SyncedAt      string `json:"synced_at"`
		Items         []struct {
			ID          string   `json:"id"`
			CompanyCode string   `json:"company_code"`
			Name        string   `json:"name"`
			Alias       string   `json:"alias"`
			Department  string   `json:"department"`
			Departments []string `json:"departments"`
			JobTitle    string   `json:"job_title"`
		} `json:"items"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, err
	}
	if doc.SchemaVersion != 1 {
		return nil, fmt.Errorf("不支持的组织架构版本 %d", doc.SchemaVersion)
	}
	if !hrOrgRevFormat.MatchString(strings.TrimSpace(doc.Revision)) {
		return nil, errors.New("组织架构版本号格式非法")
	}
	syncedAt, err := time.Parse(time.RFC3339, strings.TrimSpace(doc.SyncedAt))
	if err != nil || syncedAt.IsZero() {
		return nil, errors.New("组织架构缺少合法 synced_at")
	}
	now := s.nowTime()
	if now.Sub(syncedAt) > hrOrgDirectoryMaxAge {
		return nil, fmt.Errorf("组织架构同步时间已过期（%s）", doc.SyncedAt)
	}
	if syncedAt.After(now.Add(hrOrgDirectoryMaxFutureSkew)) {
		return nil, fmt.Errorf("组织架构同步时间晚于当前时间（%s）", doc.SyncedAt)
	}
	if len(doc.Items) == 0 {
		return nil, errors.New("组织架构人员列表为空")
	}

	wantPrefix := contribAdminCompanyCode + ":"
	seen := make(map[string]bool, len(doc.Items))
	out := make([]contribAdminStaff, 0, len(doc.Items))
	for _, it := range doc.Items {
		id := strings.TrimSpace(it.ID)
		cc := strings.TrimSpace(it.CompanyCode)
		if cc != contribAdminCompanyCode || !strings.HasPrefix(id, wantPrefix) || len(id) <= len(wantPrefix) {
			return nil, fmt.Errorf("组织架构包含非法身份 %q", it.ID)
		}
		if seen[id] {
			return nil, fmt.Errorf("组织架构包含重复身份 %q", id)
		}
		seen[id] = true
		isMedia := slices.Contains(it.Departments, contribMediaDeptName)
		dept := plaintext.FirstNonEmpty(strings.TrimSpace(it.Department), strings.Join(it.Departments, " / "), "未分配部门")
		out = append(out, contribAdminStaff{
			ID:           id,
			Name:         plaintext.TruncateRunes(strings.TrimSpace(it.Name), 40),
			Alias:        plaintext.TruncateRunes(strings.TrimSpace(it.Alias), 40),
			Department:   plaintext.TruncateRunes(dept, 64),
			JobTitle:     plaintext.TruncateRunes(strings.TrimSpace(it.JobTitle), 64),
			IsMediaDept:  isMedia,
			IsSuperAdmin: id == contribSuperAdminID,
		})
	}
	return out, nil
}

func sortContribAdminDirectory(list []contribAdminStaff) {
	rank := func(st contribAdminStaff) int {
		switch {
		case st.IsSuperAdmin:
			return 0
		case st.IsMediaDept:
			return 1
		default:
			return 2
		}
	}
	sort.SliceStable(list, func(i, j int) bool {
		ri, rj := rank(list[i]), rank(list[j])
		if ri != rj {
			return ri < rj
		}
		if list[i].Department != list[j].Department {
			return list[i].Department < list[j].Department
		}
		return list[i].Name < list[j].Name
	})
}

// ensureExtraLoadedLocked 仅在首次访问时加载特批名单到内存；
// 若持久化文件已存在但损坏或暂时不可读，绝不回落默认名单（避免已撤销的默认特批人员复活），
// 并在失败后按 contribExtraLoadRetryEvery 退避重读，避免逐请求扫盘。
func (s *contribAdminService) ensureExtraLoadedLocked() {
	if s.extraLoaded {
		return
	}
	if !s.extraLoadFailedAt.IsZero() && s.nowTime().Sub(s.extraLoadFailedAt) < contribExtraLoadRetryEvery {
		return
	}
	if s.accessPath == "" {
		s.extraIDs = slices.Clone(contribDefaultExtraAdminIDs)
		s.extraLoaded = true
		return
	}
	raw, err := os.ReadFile(s.accessPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			s.extraIDs = slices.Clone(contribDefaultExtraAdminIDs)
			s.extraLoaded = true
			s.extraLoadFailedAt = time.Time{}
			return
		}
		s.extraLoadFailedAt = s.nowTime()
		log.Printf("contrib-admin: 读取特批名单失败（不回落默认授权，%v 后再试）：%v", contribExtraLoadRetryEvery, err)
		return
	}
	var doc contribAdminAccessDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		s.extraLoadFailedAt = s.nowTime()
		log.Printf("contrib-admin: 解析特批名单失败（不回落默认授权，%v 后再试）：%v", contribExtraLoadRetryEvery, err)
		return
	}
	if doc.ExtraAdminIDs == nil {
		s.extraIDs = []string{}
		s.extraLoaded = true
		s.extraLoadFailedAt = time.Time{}
		return
	}
	s.extraIDs = sanitizeStoredExtraAdminIDs(doc.ExtraAdminIDs)
	s.extraLoaded = true
	s.extraLoadFailedAt = time.Time{}
}

// syncExtraFromDiskLocked 在写盘返回异常（例如 rename 成功但父目录 fsync 失败）时尽量回读磁盘真相，避免内存与磁盘分叉。
func (s *contribAdminService) syncExtraFromDiskLocked() {
	raw, err := os.ReadFile(s.accessPath)
	if err != nil {
		return
	}
	var doc contribAdminAccessDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		return
	}
	if doc.ExtraAdminIDs == nil {
		s.extraIDs = []string{}
	} else {
		s.extraIDs = sanitizeStoredExtraAdminIDs(doc.ExtraAdminIDs)
	}
	s.extraLoaded = true
	s.extraLoadFailedAt = time.Time{}
}

func (s *contribAdminService) extraAdminIDs() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ensureExtraLoadedLocked()
	return slices.Clone(s.extraIDs)
}

func sanitizeStoredExtraAdminIDs(ids []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(ids))
	wantPrefix := contribAdminCompanyCode + ":"
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" || id == contribSuperAdminID || !strings.HasPrefix(id, wantPrefix) || len(id) <= len(wantPrefix) || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out
}

func validateExtraAdminIDs(ids []string, dir []contribAdminStaff) ([]string, error) {
	fixed := map[string]bool{contribSuperAdminID: true}
	known := make(map[string]bool, len(dir))
	for _, st := range dir {
		known[st.ID] = true
		if st.IsSuperAdmin || st.IsMediaDept {
			fixed[st.ID] = true
		}
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(ids))
	wantPrefix := contribAdminCompanyCode + ":"
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" || !strings.HasPrefix(id, wantPrefix) || len(id) <= len(wantPrefix) || !known[id] {
			return nil, fmt.Errorf("%w：%s", errContribInvalidMember, raw)
		}
		if fixed[id] || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out, nil
}

func (s *contribAdminService) setExtraAdminIDs(ctx context.Context, ids []string, updatedBy string) ([]string, []contribAdminStaff, error) {
	dir, err := s.fetchFreshDirectory(ctx)
	if err != nil {
		return nil, nil, err
	}
	clean, err := validateExtraAdminIDs(ids, dir)
	if err != nil {
		return nil, nil, err
	}
	if s.accessPath == "" {
		return nil, nil, errors.New("未配置权限存储路径")
	}
	doc := contribAdminAccessDoc{
		SchemaVersion: 1,
		ExtraAdminIDs: clean,
		UpdatedAt:     s.nowTime().UTC().Format(time.RFC3339),
		UpdatedBy:     strings.TrimSpace(updatedBy),
	}
	raw, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return nil, nil, err
	}
	raw = append(raw, '\n')
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := durable.WriteFile(s.accessPath, ".contrib-admin-access-*.json", raw, 0o755); err != nil {
		s.syncExtraFromDiskLocked()
		return nil, nil, err
	}
	s.extraIDs = slices.Clone(clean)
	s.extraLoaded = true
	s.extraLoadFailedAt = time.Time{}
	return clean, dir, nil
}

// resolveCaller 纯内存判断当前调用者权限：直接读 FBIF-登录中心 在 X-FBIF-User 下发的实时部门链与内存特批名单，
// 零网络请求、零磁盘读取、零阻塞。
func (s *contribAdminService) resolveCaller(caller contribAdminCaller) (contribAdminStaff, contribAdminAccess, []string) {
	extras := s.extraAdminIDs()
	isMedia := slices.Contains(caller.Departments, contribMediaDeptName)
	dept := plaintext.FirstNonEmpty(strings.TrimSpace(caller.Department), strings.Join(caller.Departments, " / "))
	if dept == "" {
		if isMedia {
			dept = contribMediaDeptName
		} else {
			dept = "其他部门"
		}
	}
	staff := contribAdminStaff{
		ID:           caller.ID,
		Name:         plaintext.FirstNonEmpty(strings.TrimSpace(caller.Name), "内部同事"),
		Department:   plaintext.TruncateRunes(dept, 64),
		IsMediaDept:  isMedia,
		IsSuperAdmin: caller.ID == contribSuperAdminID,
	}
	access := resolveContribAccess(staff, extras)
	return staff, access, extras
}

func resolveContribAccess(staff contribAdminStaff, extraAdminIDs []string) contribAdminAccess {
	if staff.ID == contribSuperAdminID || staff.IsSuperAdmin {
		return contribAdminAccess{
			Level:           "super_admin",
			Label:           "超级管理员",
			TagColor:        "purple",
			CanReview:       true,
			CanManageAccess: true,
			CanViewAccess:   true,
			Source:          "超级管理员",
		}
	}
	if staff.IsMediaDept {
		return contribAdminAccess{
			Level:           "admin",
			Label:           "可审批",
			TagColor:        "blue",
			CanReview:       true,
			CanManageAccess: false,
			CanViewAccess:   true,
			Source:          "媒体部默认",
		}
	}
	if slices.Contains(extraAdminIDs, staff.ID) {
		return contribAdminAccess{
			Level:           "admin",
			Label:           "特批可审批",
			TagColor:        "turquoise",
			CanReview:       true,
			CanManageAccess: false,
			CanViewAccess:   true,
			Source:          "特批开通",
		}
	}
	return contribAdminAccess{
		Level:           "viewer",
		Label:           "仅查看",
		TagColor:        "neutral",
		CanReview:       false,
		CanManageAccess: false,
		CanViewAccess:   false,
		Source:          "其他部门",
	}
}
