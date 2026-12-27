package main

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
)

func TestPublishDeliveryRecoverRetiredApp(t *testing.T) {
	t.Setenv(publishNotificationAppsEnv, `[{"id":"active","name":"测试应用","app_id":"cli_test","app_secret":"test-only-value"}]`)
	env := newPublishTestEnv(t)
	store := newPublishDeliverySettingsStore(filepath.Join(t.TempDir(), "delivery.json"))
	env.pipeline.deliverySettings = store
	if err := store.write(publishDeliverySettings{AppProfileID: "retired", ChatIDs: []string{"oc_test"}, AutoPublish: true}); err != nil {
		t.Fatal(err)
	}

	mux := newPublishTestMux(t, env)
	const path = "/api/publish/delivery-settings"
	get := doPublishReq(mux, http.MethodGet, path, "", true)
	var view struct {
		Settings    publishDeliverySettings `json:"settings"`
		Unavailable bool                    `json:"app_unavailable"`
		Apps        []struct{ ID string }   `json:"apps"`
	}
	if get.Code != http.StatusOK || json.Unmarshal(get.Body.Bytes(), &view) != nil ||
		!view.Unavailable || view.Settings.AppProfileID != "retired" || !view.Settings.AutoPublish ||
		len(view.Apps) != 1 || view.Apps[0].ID != "active" || strings.Contains(get.Body.String(), "test-only-value") {
		t.Fatalf("管理端应能看到失效选择和可用应用，且不泄露密钥，状态码 %d", get.Code)
	}
	if _, _, err := store.snapshotWithApps(); err == nil {
		t.Fatal("失效应用不能用于实际投递")
	}

	disable := doPublishReq(mux, http.MethodPut, path, `{"app_profile_id":"retired","chat_ids":["oc_test"],"auto_publish":false}`, true)
	if disable.Code != http.StatusOK {
		t.Fatalf("应能关闭自动发布，状态码 %d", disable.Code)
	}
	enable := doPublishReq(mux, http.MethodPut, path, `{"app_profile_id":"retired","chat_ids":["oc_test"],"auto_publish":true}`, true)
	if enable.Code != http.StatusBadRequest {
		t.Fatalf("失效应用不得重新开启自动发布，状态码 %d", enable.Code)
	}
	replace := doPublishReq(mux, http.MethodPut, path, `{"app_profile_id":"active","chat_ids":["oc_test"]}`, true)
	if replace.Code == http.StatusOK {
		t.Fatal("换应用必须验证当前用户的群可见性")
	}
	current, err := store.Read()
	if err != nil || current.AutoPublish || current.AppProfileID != "retired" {
		t.Fatalf("拒绝的更改不应落盘，err=%v", err)
	}
	apps := []feishuNotificationApp{{ID: "active"}}
	selection := publishDeliverySelectionRequest{AppProfileID: "active", ChatIDs: current.ChatIDs}
	if _, err := publishDeliverySelectionFromRequest(selection, current, apps, nil, "tester"); err == nil {
		t.Fatal("不可见的群不能沿用")
	}
	next, err := publishDeliverySelectionFromRequest(selection, current, apps, []feishuChat{{ChatID: "oc_test"}}, "tester")
	if err != nil || next.AppProfileID != "active" {
		t.Fatalf("可见群应允许改选，err=%v", err)
	}
}
