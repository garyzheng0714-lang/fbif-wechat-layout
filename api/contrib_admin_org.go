package main

// contrib_admin_org.go — 客户投稿管理后台的组织架构与服务端权限：
//   1. 郑梽煌（FJY632B9P3E:on_b1205f9f75e166970df1a4eed95894a6）为超级管理员；
//   2. 媒体部及其全部子部门成员通过公司现有飞书登录应用（FEISHU_LOGIN_APP_ID/SECRET）的通讯录接口实时识别，默认可审批；
//   3. 莫特（陈实）与贝拉默认特批可审批，特批名单持久化在 contrib-admin-access.json，仅超级管理员可增减；
//   4. 其余公司内部飞书同事（company_code == FJY632B9P3E）可查看稿件与参与内部讨论，无审批与权限管理能力。
//
// 性能保障（2026-12-23 修复打开管理后台偶发卡顿 12~19 秒）：
//   - 拉取各部门成员改为 6 路并发（受控并发，低于飞书频控），单次全量刷新由 12~19s 降至 ~1.5s；
//   - 复用 feishu.Client 保留 tenant_access_token；
//   - 通讯录快照持久化到 contrib-admin-dir-cache.json，启动即读盘并在后台预热；
//   - 缓存过期走 stale-while-revalidate + singleflight：任何用户请求只要已有内存或磁盘快照即毫秒级返回，绝不阻塞等待飞书 API。

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"fbif-wechat-layout/api/internal/durable"
	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/plaintext"
)

const (
	contribAdminCompanyCode    = "FJY632B9P3E"
	contribSuperAdminID        = "FJY632B9P3E:on_b1205f9f75e166970df1a4eed95894a6" // 郑梽煌
	contribMediaDeptName       = "媒体部"
	contribAdminDirTTL         = 30 * time.Minute
	contribAdminDirRetryGap    = 30 * time.Second
	contribAdminDirFetchBudget = 30 * time.Second
	contribAdminDirConcurrency = 6
)

var contribDefaultExtraAdminIDs = []string{
	"FJY632B9P3E:on_b74c068f5b85658d620088dca634d5b0", // 陈实（Mote莫特）
	"FJY632B9P3E:on_7135a73093defb9571db7ec905e7d862", // 贝拉（Isabella）
}

type contribAdminCaller struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	CompanyCode string `json:"company_code"`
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

type contribAdminDirCacheDoc struct {
	SchemaVersion int                 `json:"schema_version"`
	UpdatedAt     string              `json:"updated_at,omitempty"`
	Items         []contribAdminStaff `json:"items"`
}

type contribAdminService struct {
	accessPath     string
	dirCachePath   string
	fetchDirectory func(ctx context.Context) ([]contribAdminStaff, error)
	now            func() time.Time

	mu          sync.Mutex
	directory   []contribAdminStaff
	dirLoadedAt time.Time
	dirTriedAt  time.Time
	dirLastErr  error
	refreshCh   chan struct{}

	feishuMu     sync.Mutex
	feishuClient *feishu.Client
	feishuAppID  string
	feishuSecret string
}

func newContribAdminService(dataDir string, fetchFn func(context.Context) ([]contribAdminStaff, error), nowFn func() time.Time) *contribAdminService {
	if nowFn == nil {
		nowFn = time.Now
	}
	s := &contribAdminService{
		accessPath:     filepath.Join(dataDir, "contrib-admin-access.json"),
		dirCachePath:   filepath.Join(dataDir, "contrib-admin-dir-cache.json"),
		fetchDirectory: fetchFn,
		now:            nowFn,
	}
	s.loadDirCacheFromDisk()
	return s
}

func newContribAdminServiceFromEnv(dataDir string) *contribAdminService {
	s := newContribAdminService(dataDir, nil, time.Now)
	s.fetchDirectory = s.fetchFeishuDirectory
	if appID, appSecret := feishuLoginApp(); appID != "" && appSecret != "" {
		s.warmAsync()
	}
	return s
}

func (s *contribAdminService) nowTime() time.Time {
	if s.now != nil {
		return s.now()
	}
	return time.Now()
}

func (s *contribAdminService) loadDirCacheFromDisk() {
	if s.dirCachePath == "" {
		return
	}
	raw, err := os.ReadFile(s.dirCachePath)
	if err != nil {
		return
	}
	var doc contribAdminDirCacheDoc
	if err := json.Unmarshal(raw, &doc); err != nil || len(doc.Items) == 0 {
		return
	}
	sortContribAdminDirectory(doc.Items)
	loadedAt, err := time.Parse(time.RFC3339, strings.TrimSpace(doc.UpdatedAt))
	if err != nil {
		loadedAt = time.Time{}
	}
	s.mu.Lock()
	s.directory = slices.Clone(doc.Items)
	s.dirLoadedAt = loadedAt
	s.mu.Unlock()
}

func (s *contribAdminService) saveDirCacheToDisk(list []contribAdminStaff, at time.Time) {
	if s.dirCachePath == "" || len(list) == 0 {
		return
	}
	doc := contribAdminDirCacheDoc{
		SchemaVersion: 1,
		UpdatedAt:     at.UTC().Format(time.RFC3339),
		Items:         list,
	}
	raw, err := json.Marshal(doc)
	if err != nil {
		return
	}
	if err := durable.WriteFile(s.dirCachePath, ".contrib-admin-dir-*.json", raw, 0o755); err != nil {
		log.Printf("contrib-admin: 持久化通讯录缓存失败：%v", err)
	}
}

func (s *contribAdminService) warmAsync() {
	if s.fetchDirectory == nil {
		return
	}
	s.mu.Lock()
	if s.refreshCh == nil {
		s.startRefreshLocked()
	}
	s.mu.Unlock()
}

// startRefreshLocked 启动单飞后台刷新；调用方必须已持有 s.mu。
func (s *contribAdminService) startRefreshLocked() chan struct{} {
	ch := make(chan struct{})
	s.refreshCh = ch
	fetch := s.fetchDirectory
	go func() {
		defer close(ch)
		fetchCtx, cancel := context.WithTimeout(context.Background(), contribAdminDirFetchBudget)
		defer cancel()
		list, err := fetch(fetchCtx)
		doneAt := s.nowTime()
		if err == nil && len(list) > 0 {
			sortContribAdminDirectory(list)
			s.saveDirCacheToDisk(list, doneAt)
		}
		s.mu.Lock()
		s.dirTriedAt = doneAt
		if err != nil {
			s.dirLastErr = err
			log.Printf("contrib-admin: 读取飞书通讯录失败：%v", err)
		} else {
			s.directory = slices.Clone(list)
			s.dirLoadedAt = doneAt
			s.dirLastErr = nil
		}
		s.refreshCh = nil
		s.mu.Unlock()
	}()
	return ch
}

func (s *contribAdminService) waitRefresh() {
	s.mu.Lock()
	ch := s.refreshCh
	s.mu.Unlock()
	if ch != nil {
		<-ch
	}
}

func (s *contribAdminService) directorySnapshot(ctx context.Context) ([]contribAdminStaff, error) {
	now := s.nowTime()
	s.mu.Lock()
	cached := s.directory
	fresh := len(cached) > 0 && !s.dirLoadedAt.IsZero() && now.Sub(s.dirLoadedAt) < contribAdminDirTTL
	if fresh || s.fetchDirectory == nil {
		out := slices.Clone(cached)
		s.mu.Unlock()
		return out, nil
	}
	if len(cached) > 0 {
		// Stale-While-Revalidate：已有内存或磁盘快照时立即返回，仅在后台单飞刷新，绝不阻塞页面打开。
		canRetry := s.dirTriedAt.IsZero() || now.Sub(s.dirTriedAt) >= contribAdminDirRetryGap
		if s.refreshCh == nil && canRetry {
			s.startRefreshLocked()
		}
		out := slices.Clone(cached)
		s.mu.Unlock()
		return out, nil
	}
	// 首次彻底无缓存（连磁盘快照也没有）：单飞合并并发请求，等这一轮拉完。
	ch := s.refreshCh
	if ch == nil {
		ch = s.startRefreshLocked()
	}
	s.mu.Unlock()

	select {
	case <-ch:
	case <-ctx.Done():
		return nil, ctx.Err()
	}

	s.mu.Lock()
	out := slices.Clone(s.directory)
	err := s.dirLastErr
	s.mu.Unlock()
	if len(out) > 0 {
		return out, nil
	}
	return nil, err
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

func (s *contribAdminService) setExtraAdminIDs(ctx context.Context, ids []string, updatedBy string) ([]string, error) {
	dir, _ := s.directorySnapshot(ctx)
	clean := normalizeExtraAdminIDs(ids, dir)
	if s.accessPath == "" {
		return clean, errors.New("未配置权限存储路径")
	}
	doc := contribAdminAccessDoc{
		SchemaVersion: 1,
		ExtraAdminIDs: clean,
		UpdatedAt:     s.nowTime().UTC().Format(time.RFC3339),
		UpdatedBy:     strings.TrimSpace(updatedBy),
	}
	raw, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return nil, err
	}
	raw = append(raw, '\n')
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := durable.WriteFile(s.accessPath, ".contrib-admin-access-*.json", raw, 0o755); err != nil {
		return nil, err
	}
	return clean, nil
}

func (s *contribAdminService) resolve(ctx context.Context, caller contribAdminCaller) (contribAdminStaff, contribAdminAccess, []contribAdminStaff, []string) {
	dir, _ := s.directorySnapshot(ctx)
	extras := s.extraAdminIDs()
	var staff contribAdminStaff
	found := false
	for _, st := range dir {
		if st.ID == caller.ID {
			staff = st
			found = true
			break
		}
	}
	if !found {
		staff = contribAdminStaff{
			ID:           caller.ID,
			Name:         plaintext.FirstNonEmpty(strings.TrimSpace(caller.Name), "内部同事"),
			Department:   "其他部门",
			JobTitle:     "",
			IsSuperAdmin: caller.ID == contribSuperAdminID,
		}
	}
	if strings.TrimSpace(staff.Name) == "" {
		staff.Name = plaintext.FirstNonEmpty(strings.TrimSpace(caller.Name), "内部同事")
	}
	access := resolveContribAccess(staff, extras)
	return staff, access, dir, extras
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

func (s *contribAdminService) sharedFeishuClient() (*feishu.Client, error) {
	appID, appSecret := feishuLoginApp()
	if appID == "" || appSecret == "" {
		return nil, errors.New("未配置 FEISHU_LOGIN_APP_ID / FEISHU_LOGIN_APP_SECRET")
	}
	s.feishuMu.Lock()
	defer s.feishuMu.Unlock()
	if s.feishuClient == nil || s.feishuAppID != appID || s.feishuSecret != appSecret {
		s.feishuClient = feishu.NewClient(appID, appSecret, 15*time.Second)
		s.feishuAppID = appID
		s.feishuSecret = appSecret
	}
	return s.feishuClient, nil
}

func (s *contribAdminService) fetchFeishuDirectory(ctx context.Context) ([]contribAdminStaff, error) {
	client, err := s.sharedFeishuClient()
	if err != nil {
		return nil, err
	}
	return fetchContribFeishuDirectory(ctx, client)
}

func fetchContribFeishuDirectory(ctx context.Context, client *feishu.Client) ([]contribAdminStaff, error) {
	type feishuDept struct {
		OpenDepartmentID   string `json:"open_department_id"`
		ParentDepartmentID string `json:"parent_department_id"`
		Name               string `json:"name"`
	}
	deptName := map[string]string{}
	deptParent := map[string]string{}
	deptOrder := make([]string, 0, 32)
	pageToken := ""
	for {
		q := url.Values{
			"page_size":          {"50"},
			"fetch_child":        {"true"},
			"department_id_type": {"open_department_id"},
		}
		if pageToken != "" {
			q.Set("page_token", pageToken)
		}
		var data struct {
			Items     []feishuDept `json:"items"`
			HasMore   bool         `json:"has_more"`
			PageToken string       `json:"page_token"`
		}
		err := client.Do(ctx, feishu.Call{
			Method: http.MethodGet,
			Path:   "/open-apis/contact/v3/departments/0/children",
			Query:  q,
			Limit:  2 << 20,
			Words:  feishu.OpWords("读取部门列表"),
		}, &data)
		if err != nil {
			return nil, err
		}
		for _, d := range data.Items {
			id := strings.TrimSpace(d.OpenDepartmentID)
			if id == "" {
				continue
			}
			if _, seen := deptName[id]; !seen {
				deptOrder = append(deptOrder, id)
			}
			deptName[id] = strings.TrimSpace(d.Name)
			deptParent[id] = strings.TrimSpace(d.ParentDepartmentID)
		}
		if !data.HasMore || data.PageToken == "" {
			break
		}
		pageToken = data.PageToken
	}

	mediaDepts := map[string]bool{}
	var isUnderMedia func(id string, depth int) bool
	isUnderMedia = func(id string, depth int) bool {
		if id == "" || id == "0" || depth > 16 {
			return false
		}
		if v, ok := mediaDepts[id]; ok {
			return v
		}
		if deptName[id] == contribMediaDeptName {
			mediaDepts[id] = true
			return true
		}
		res := isUnderMedia(deptParent[id], depth+1)
		mediaDepts[id] = res
		return res
	}
	for _, id := range deptOrder {
		isUnderMedia(id, 0)
	}

	type feishuUser struct {
		UnionID       string   `json:"union_id"`
		Name          string   `json:"name"`
		EnName        string   `json:"en_name"`
		Nickname      string   `json:"nickname"`
		JobTitle      string   `json:"job_title"`
		DepartmentIDs []string `json:"department_ids"`
		Status        struct {
			IsFrozen   bool `json:"is_frozen"`
			IsResigned bool `json:"is_resigned"`
			IsExited   bool `json:"is_exited"`
		} `json:"status"`
	}

	scanDepts := append([]string{"0"}, deptOrder...)
	deptResults := make([][]feishuUser, len(scanDepts))
	workerCtx, cancelWorkers := context.WithCancel(ctx)
	defer cancelWorkers()

	jobs := make(chan int, len(scanDepts))
	for i := range scanDepts {
		jobs <- i
	}
	close(jobs)

	var (
		wg       sync.WaitGroup
		errOnce  sync.Once
		firstErr error
	)
	workers := min(contribAdminDirConcurrency, len(scanDepts))
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				if workerCtx.Err() != nil {
					return
				}
				did := scanDepts[idx]
				pt := ""
				var collected []feishuUser
				for {
					q := url.Values{
						"department_id":      {did},
						"page_size":          {"50"},
						"user_id_type":       {"open_id"},
						"department_id_type": {"open_department_id"},
					}
					if pt != "" {
						q.Set("page_token", pt)
					}
					var data struct {
						Items     []feishuUser `json:"items"`
						HasMore   bool         `json:"has_more"`
						PageToken string       `json:"page_token"`
					}
					err := client.Do(workerCtx, feishu.Call{
						Method: http.MethodGet,
						Path:   "/open-apis/contact/v3/users/find_by_department",
						Query:  q,
						Limit:  2 << 20,
						Words:  feishu.OpWords("读取部门成员"),
					}, &data)
					if err != nil {
						errOnce.Do(func() {
							firstErr = fmt.Errorf("部门 %s：%w", did, err)
							cancelWorkers()
						})
						return
					}
					collected = append(collected, data.Items...)
					if !data.HasMore || data.PageToken == "" {
						break
					}
					pt = data.PageToken
				}
				deptResults[idx] = collected
			}
		}()
	}
	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}

	byUnion := map[string]contribAdminStaff{}
	for _, users := range deptResults {
		for _, u := range users {
			if u.Status.IsResigned || u.Status.IsFrozen || u.Status.IsExited {
				continue
			}
			uid := strings.TrimSpace(u.UnionID)
			if uid == "" {
				continue
			}
			staffID := contribAdminCompanyCode + ":" + uid
			isMedia := false
			mediaSub := ""
			firstDept := ""
			for _, ud := range u.DepartmentIDs {
				name := deptName[ud]
				if firstDept == "" && name != "" {
					firstDept = name
				}
				if mediaDepts[ud] {
					isMedia = true
					if name != "" && name != contribMediaDeptName && mediaSub == "" {
						mediaSub = name
					}
				}
			}
			deptLabel := firstDept
			if isMedia {
				if mediaSub != "" {
					deptLabel = contribMediaDeptName + " / " + mediaSub
				} else {
					deptLabel = contribMediaDeptName
				}
			}
			if deptLabel == "" {
				deptLabel = "未分配部门"
			}
			name := plaintext.TruncateRunes(strings.TrimSpace(u.Name), 40)
			alias := plaintext.TruncateRunes(strings.TrimSpace(u.Nickname), 40)
			if alias == "" || alias == name {
				en := plaintext.TruncateRunes(strings.TrimSpace(u.EnName), 40)
				if en != "" && en != name {
					alias = en
				} else {
					alias = ""
				}
			}
			byUnion[staffID] = contribAdminStaff{
				ID:           staffID,
				Name:         name,
				Alias:        alias,
				Department:   plaintext.TruncateRunes(deptLabel, 64),
				JobTitle:     plaintext.TruncateRunes(strings.TrimSpace(u.JobTitle), 64),
				IsMediaDept:  isMedia,
				IsSuperAdmin: staffID == contribSuperAdminID,
			}
		}
	}
	list := make([]contribAdminStaff, 0, len(byUnion))
	for _, st := range byUnion {
		list = append(list, st)
	}
	return list, nil
}
