package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestAgentBlocklistRestartMissingHubDisablesSavedState(t *testing.T) {
	t.Setenv("SSO_HUB_URL", "")
	t.Setenv("SSO_HUB_KEY", "")
	saved := blocklistState{
		Synced:   true,
		Revision: 42,
		Entries:  map[string]blockEntry{"blocked": {Reason: "test"}},
	}
	raw, err := json.Marshal(saved)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "agent-blocklist.json")
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}

	b := newAgentBlocklistFromEnv(path)
	if b.hubURL != "" {
		t.Fatal("测试要求中台配置无效")
	}
	if b.Check("unlisted") == nil {
		t.Error("没有可用的中台配置，旧名单外的账号仍能通过")
	}
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(raw, after) {
		t.Error("应保留原磁盘快照供恢复配置后使用")
	}
}
