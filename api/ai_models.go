package main

// ai_models.go — 本服务唯一的大模型入口装配层；协议、流式保活、重试与 token 统计在 api/internal/ai。

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"time"

	"fbif-wechat-layout/api/internal/ai"
)

type (
	aiTier       = ai.Tier
	aiTokenUsage = ai.TokenUsage
	aiUsage      = ai.Usage
)

const (
	mimoResponsesPath          = ai.ResponsesPath
	mimoChatPath               = ai.ChatPath
	aiTierPro                  = ai.TierPro
	aiTierFlash                = ai.TierFlash
	aiTierVision               = ai.TierVision
	aiTierEditorVision  aiTier = "editor-vision"
	aiTierRisk          aiTier = "review"
	aiTierNews          aiTier = "news"
	aiTierReprint       aiTier = "reprint"
	aiTierReprintVision aiTier = "reprint-vision"
)

// 转载沿用同一套取证和校对规则，只分开中台用途，普通稿与手工直发仍和网页校对一致。
func (publishOrdinaryFlow) modelTier(tier aiTier) aiTier { return tier }

// 编辑器和普通稿共用看图模型，只有编辑器预填需要尽早交还操作。
func (publishManualEditorFlow) modelTier(tier aiTier) aiTier {
	if tier == aiTierVision {
		return aiTierEditorVision
	}
	return tier
}

func (*reprintOps) modelTier(tier aiTier) aiTier {
	switch tier {
	case aiTierVision:
		return aiTierReprintVision
	case aiTierRisk, aiTierPro:
		return aiTierReprint
	}
	return tier
}

func modelHubEnabled() bool {
	base, key := modelHubSettings()
	return base != "" || key != ""
}

func aiModel(tier aiTier) string {
	if tier == aiTierEditorVision {
		tier = aiTierVision
	}
	if modelHubEnabled() {
		switch tier {
		case aiTierVision:
			return "vision"
		case aiTierFlash:
			return "fast"
		case aiTierRisk, aiTierReprint, aiTierReprintVision:
			return string(tier)
		case aiTierNews:
			return "flash"
		default:
			return "copy"
		}
	}
	return aiModelSetting(tier == aiTierFlash || tier == aiTierVision || tier == aiTierReprintVision)
}

var (
	errAIKeyMissing   = errors.New(mimoAPIKeyEnv + " 未配置")
	errAIStalled      = ai.ErrStalled
	aiHTTPClient      = &http.Client{CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	aiIdleTimeout     = 2 * time.Minute
	aiCallMaxDuration = 15 * time.Minute
	aiRetryDelays     = []time.Duration{2 * time.Second, 6 * time.Second}
)

func currentAIClient(model string) *ai.Client {
	client := &ai.Client{
		Credential:  aiCredential,
		HTTPClient:  aiHTTPClient,
		IdleTimeout: aiIdleTimeout,
		MaxDuration: aiCallMaxDuration,
		RetryDelays: aiRetryDelays,
	}
	if modelHubEnabled() {
		client.HubTask = model
	}
	return client
}

func aiCredential(ctx context.Context) (key, baseURL string, err error) {
	if base, key := modelHubSettings(); base != "" || key != "" {
		u, err := url.Parse(base)
		if err != nil || key == "" || u.Hostname() != "127.0.0.1" || u.Port() == "" || base != "http://"+u.Host+"/api/model/v1" {
			return "", "", errors.New("中台模型地址或项目钥匙未配齐")
		}
		return key, base, nil
	}
	hub, on, err := hubSecrets()
	if on {
		if err != nil {
			return "", "", err
		}
		cred := hub.Credential(ctx)
		if cred == nil {
			return "", "", errHubMimoMissing
		}
		return cred.key, cred.origin + "/v1", nil
	}
	if key = aiAPIKey(); key == "" {
		return "", "", errAIKeyMissing
	}
	return key, aiBaseURL(), nil
}

func aiConfigured() bool {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	key, base, err := aiCredential(ctx)
	if err != nil || !modelHubEnabled() {
		return err == nil
	}
	// 部署就绪检查只查项目权限，不触发计费推理。
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/models", nil)
	if err != nil {
		return false
	}
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("X-FBIF-Task", "copy")
	resp, err := aiHTTPClient.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

func withAIUsage(ctx context.Context, rec *aiUsage) context.Context { return ai.WithUsage(ctx, rec) }

func aiResponsesCall(ctx context.Context, tier aiTier, prompt string, content []map[string]any) (string, error) {
	model := aiModel(tier)
	client := currentAIClient(model)
	if client.HubTask != "" {
		// 后台预填、风险检查与校对都可能静默超过两分钟才有首个输出。
		// 中台允许整次请求用 295 秒，调用方的取消和更短截止时间仍然生效。
		switch tier {
		case aiTierEditorVision, aiTierFlash, aiTierNews:
			// 交互预填、短改写和快讯撰写保留原短时限。
		default:
			client.IdleTimeout = min(5*time.Minute, client.MaxDuration)
		}
	}
	return client.Responses(ctx, model, prompt, content)
}

func aiRewriteCall(ctx context.Context, model, systemPrompt, text string) (string, error) {
	return currentAIClient(model).Rewrite(ctx, model, systemPrompt, text)
}

func aiExtractChatText(respBody []byte, statusCode int) (string, error) {
	return ai.ExtractChatText(respBody, statusCode)
}
