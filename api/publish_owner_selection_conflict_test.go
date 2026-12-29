package main

import (
	"context"
	"net/http"
	"path/filepath"
	"testing"
)

func TestLateOwnerSelectionKeepsNewSettings(t *testing.T) {
	t.Setenv(publishNotificationAppsEnv, `[{"id":"review-app","name":"测试应用","app_id":"cli_unit","app_secret":"fixture"}]`)
	for _, chat := range []string{"oc_review", "oc_new"} {
		t.Run(chat, func(t *testing.T) {
			env := newPublishTestEnv(t)
			store := newPublishDeliverySettingsStore(filepath.Join(t.TempDir(), "delivery.json"))
			env.pipeline.deliverySettings = store
			if err := store.write(publishDeliverySettings{AppProfileID: "review-app", ChatIDs: []string{"oc_review"}}); err != nil {
				t.Fatal(err)
			}
			// 在取群成员期间插入另一个管理员的保存，无需依赖调度或计时。
			env.pipeline.distributionOwnerLister = func(context.Context, string, string) ([]publishDistributionOwner, error) {
				next := publishDeliverySettings{AppProfileID: "review-app", ChatIDs: []string{chat}, DistributionOwnersApp: "review-app", DistributionOwners: []publishDistributionOwner{{OpenID: "ou_new", Name: "乙"}}}
				if err := store.write(next); err != nil {
					t.Fatal(err)
				}
				return []publishDistributionOwner{{OpenID: "ou_old", Name: "甲"}}, nil
			}
			mux := newPublishTestMux(t, env)
			rec := doPublishReq(mux, http.MethodPut, "/api/publish/delivery-settings/distribution-owners", `{"open_ids":["ou_old"]}`, true)
			got, err := store.Read()
			if err != nil {
				t.Fatal(err)
			}
			if rec.Code != http.StatusConflict || len(got.ChatIDs) != 1 || got.ChatIDs[0] != chat || len(got.DistributionOwners) != 1 || got.DistributionOwners[0].OpenID != "ou_new" {
				t.Fatalf("迟到的选择不得覆盖新配置，响应 %d，保存内容 %+v", rec.Code, got)
			}
		})
	}
}
