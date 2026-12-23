package main

// contrib_admin_org.go — 客户投稿管理后台的组织架构与服务端权限：
//   1. 郑梽煌（FJY632B9P3E:on_b1205f9f75e166970df1a4eed95894a6）为超级管理员；
//   2. 审批权限直接以 FBIF-登录中心 在 X-FBIF-User 里下发的实时部门链为准（由 HR系统 飞书通讯录事件触发更新），
//      凡部门链包含「媒体部」（含全部子部门）即默认可审批，无需在业务系统里轮询或扫描飞书通讯录；
//   3. 莫特（陈实）与贝拉默认特批可审批，特批名单持久化在 contrib-admin-access.json，仅超级管理员可增减；
//   4. 其余公司内部飞书同事（company_code == FJY632B9P3E）可查看稿件与参与内部讨论，无审批与权限管理能力；
//   5. 仅权限管理页展示媒体部成员与增删特批人员时，向同机 HR系统 本机回环接口 /internal/org-directory 读取实时在职名录。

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

	defaultHROrgDirectoryURL = "http://127.0.0.1:8090/internal/org-directory"
	hrOrgDirectoryTimeout    = 3 * time.Second
	hrOrgDirectoryMaxBytes   = 4 << 20
)

var contribDefaultExtraAdminIDs = []string{
	"FJY632B9P3E:on_b74c068f5b85658d620088dca634d5b0", // 陈实（Mote莫特）
	"FJY632B9P3E:on_7135a73093defb9571db7ec905e7d862", // 贝拉（Isabella）
}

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

	mu      sync.Mutex
	lastDir []contribAdminStaff // HR系统 短暂重启时的内存兜底
}

func newContribAdminService(dataDir string, fetchFn func(context.Context) ([]contribAdminStaff, error), nowFn func() time.Time) *contribAdminService {
	if nowFn == nil {
		nowFn = time.Now
	}
	return &contribAdminService{
		accessPath:     filepath.Join(dataDir, "contrib-admin-access.json"),
		fetchDirectory: fetchFn,
		now:            nowFn,
	}
}

func newContribAdminServiceFromEnv(dataDir string) *contribAdminService {
	orgURL := strings.TrimSpace(os.Getenv("HR_ORG_DIRECTORY_URL"))
	if orgURL == "" {
		orgURL = defaultHROrgDirectoryURL
	}
	s := newContribAdminService(dataDir, nil, time.Now)
	s.orgDirURL = orgURL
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

func (s *contribAdminService) directorySnapshot(ctx context.Context) ([]contribAdminStaff, error) {
	if s.fetchDirectory == nil {
		return nil, nil
	}
	list, err := s.fetchDirectory(ctx)
	if err == nil {
		sortContribAdminDirectory(list)
		s.mu.Lock()
		s.lastDir = slices.Clone(list)
		s.mu.Unlock()
		return list, nil
	}
	log.Printf("contrib-admin: 读取 HR 组织架构快照失败：%v", err)
	s.mu.Lock()
	fallback := slices.Clone(s.lastDir)
	s.mu.Unlock()
	if len(fallback) > 0 {
		return fallback, nil
	}
	return nil, err
}

func (s *contribAdminService) fetchHROrgDirectory(ctx context.Context) ([]contribAdminStaff, error) {
	if s.orgDirURL == "" {
		return nil, errors.New("未配置 HR_ORG_DIRECTORY_URL")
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
		Items []struct {
			ID          string   `json:"id"`
			CompanyCode string   `json:"company_code"`
			Name        string   `json:"name"`
			Alias       string   `json:"alias"`
			Department  string   `json:"department"`
			Departments []string `json:"departments"`
			JobTitle    string   `json:"job_title"`
			IsTest      bool     `json:"is_test"`
		} `json:"items"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, err
	}
	out := make([]contribAdminStaff, 0, len(doc.Items))
	for _, it := range doc.Items {
		id := strings.TrimSpace(it.ID)
		if id == "" || !strings.HasPrefix(id, contribAdminCompanyCode+":") {
			continue
		}
		if it.IsTest && id != contribSuperAdminID {
			continue
		}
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

func (s *contribAdminService) extraAdminIDsLocked() []string {
	if s.accessPath == "" {
		return slices.Clone(contribDefaultExtraAdminIDs)
	}
	raw, err := os.ReadFile(s.accessPath)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			log.Printf("contrib-admin: 读取特批名单失败，回落默认名单：%v", err)
		}
		return slices.Clone(contribDefaultExtraAdminIDs)
	}
	var doc contribAdminAccessDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		log.Printf("contrib-admin: 解析特批名单失败，回落默认名单：%v", err)
		return slices.Clone(contribDefaultExtraAdminIDs)
	}
	if doc.ExtraAdminIDs == nil {
		return []string{}
	}
	return normalizeExtraAdminIDs(doc.ExtraAdminIDs, nil)
}

func (s *contribAdminService) extraAdminIDs() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.extraAdminIDsLocked()
}

func normalizeExtraAdminIDs(ids []string, dir []contribAdminStaff) []string {
	fixed := map[string]bool{contribSuperAdminID: true}
	known := map[string]bool{}
	for _, st := range dir {
		known[st.ID] = true
		if st.IsSuperAdmin || st.IsMediaDept {
			fixed[st.ID] = true
		}
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(ids))
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" || !strings.HasPrefix(id, contribAdminCompanyCode+":") || fixed[id] || seen[id] {
			continue
		}
		if len(known) > 0 && !known[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out
}

func (s *contribAdminService) setExtraAdminIDs(ctx context.Context, ids []string, updatedBy string) ([]string, []contribAdminStaff, error) {
	dir, _ := s.directorySnapshot(ctx)
	clean := normalizeExtraAdminIDs(ids, dir)
	if s.accessPath == "" {
		return clean, dir, errors.New("未配置权限存储路径")
	}
	doc := contribAdminAccessDoc{
		SchemaVersion: 1,
		ExtraAdminIDs: clean,
		UpdatedAt:     s.nowTime().UTC().Format(time.RFC3339),
		UpdatedBy:     strings.TrimSpace(updatedBy),
	}
	raw, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return nil, dir, err
	}
	raw = append(raw, '\n')
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := durable.WriteFile(s.accessPath, ".contrib-admin-access-*.json", raw, 0o755); err != nil {
		return nil, dir, err
	}
	return clean, dir, nil
}

// resolveCaller 纯内存判断当前调用者权限：直接读 FBIF-登录中心 在 X-FBIF-User 下发的实时部门链与本地特批名单，
// 零网络请求、零阻塞。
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
